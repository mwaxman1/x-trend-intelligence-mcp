import {
  XApiClient,
  XApiError,
  type XDataSourceDetails,
  type XSearchResponse,
  type XTrendsResponse,
  type XTweet,
  type XUser,
  type XUserResponse,
} from './x-api.js';

interface XquikSearchTweet {
  id: string;
  text: string;
  createdAt?: string;
  author?: {
    id?: string;
    name?: string;
    username?: string;
    verified?: boolean;
  };
  bookmarkCount?: number;
  likeCount?: number;
  quoteCount?: number;
  replyCount?: number;
  retweetCount?: number;
  viewCount?: number;
}

interface XquikSearchResponse {
  tweets: XquikSearchTweet[];
  has_next_page: boolean;
  next_cursor: string;
}

const API_BASE_URL = 'https://xquik.com/api/v1';
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;

export class XquikApiClient extends XApiClient {
  private readonly apiKey: string;

  constructor(apiKey: string) {
    super(apiKey);
    this.apiKey = apiKey;
  }

  override getDataSourceDetails(): XDataSourceDetails {
    return {
      name: 'Xquik tweet search',
      endpoint: 'GET /api/v1/x/tweets/search',
      limitations: ['Profile timelines, tweet lookup, and trends require direct X API mode'],
    };
  }

  override async searchRecentTweets(
    query: string,
    opts?: {
      maxResults?: number;
      nextToken?: string;
      startTime?: string;
      endTime?: string;
      tweetFields?: string;
      expansions?: string;
    },
  ): Promise<XSearchResponse> {
    const url = new URL(`${API_BASE_URL}/x/tweets/search`);
    const requestedLimit = opts?.maxResults ?? 100;
    const limit = Number.isFinite(requestedLimit)
      ? Math.min(Math.max(Math.trunc(requestedLimit), 1), 10_000)
      : 100;
    url.searchParams.set('q', query);
    url.searchParams.set('limit', String(limit));
    if (opts?.nextToken) url.searchParams.set('cursor', opts.nextToken);
    if (opts?.startTime) url.searchParams.set('sinceTime', opts.startTime);
    if (opts?.endTime) url.searchParams.set('untilTime', opts.endTime);

    const response = parseSearchResponse(await this.requestXquik<unknown>(url));
    const users = new Map<string, XUser>();
    const data = response.tweets.map((tweet): XTweet => {
      const author = normalizeAuthor(tweet.author);
      if (author) users.set(author.id, author);

      return {
        id: tweet.id,
        text: tweet.text,
        created_at: optionalString(tweet.createdAt),
        author_id: author?.id,
        public_metrics: {
          retweet_count: optionalNumber(tweet.retweetCount) ?? 0,
          reply_count: optionalNumber(tweet.replyCount) ?? 0,
          like_count: optionalNumber(tweet.likeCount) ?? 0,
          quote_count: optionalNumber(tweet.quoteCount) ?? 0,
          impression_count: optionalNumber(tweet.viewCount),
          bookmark_count: optionalNumber(tweet.bookmarkCount),
        },
      };
    });

    return {
      data,
      meta: {
        next_token: response.has_next_page && response.next_cursor ? response.next_cursor : undefined,
        result_count: data.length,
      },
      includes: { users: Array.from(users.values()) },
    };
  }

  override async getUserByUsername(): Promise<XUserResponse> {
    throw unsupportedOperation();
  }

  override async getUserTweets(): Promise<XSearchResponse> {
    throw unsupportedOperation();
  }

  override async getTweet(): Promise<{ data: XTweet }> {
    throw unsupportedOperation();
  }

  override async getTrends(): Promise<XTrendsResponse> {
    throw unsupportedOperation();
  }

  private async requestXquik<T>(url: URL): Promise<T> {
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'GET',
        headers: { 'x-api-key': this.apiKey, Accept: 'application/json' },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new XApiError('Network error contacting Xquik API.', 503);
    }

    const bodyText = await readResponse(response);
    let body: unknown;
    try {
      body = bodyText ? JSON.parse(bodyText) : {};
    } catch {
      body = bodyText;
    }

    if (!response.ok) {
      const error = body as { message?: string; error?: string };
      throw new XApiError(
        error?.message || error?.error || `Xquik API returned status ${response.status}`,
        response.status,
        body,
      );
    }

    return body as T;
  }
}

function unsupportedOperation(): XApiError {
  return new XApiError('Xquik source mode currently supports search-based intelligence tools only.', 501);
}

function parseSearchResponse(value: unknown): XquikSearchResponse {
  if (!value || typeof value !== 'object') {
    throw new XApiError('Xquik API returned an invalid search response.', 502);
  }

  const response = value as Partial<XquikSearchResponse>;
  if (
    !Array.isArray(response.tweets) ||
    typeof response.has_next_page !== 'boolean' ||
    typeof response.next_cursor !== 'string' ||
    response.tweets.some((tweet) => !tweet || typeof tweet.id !== 'string' || typeof tweet.text !== 'string')
  ) {
    throw new XApiError('Xquik API returned an invalid search response.', 502);
  }

  return response as XquikSearchResponse;
}

async function readResponse(response: Response): Promise<string> {
  const declaredLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_RESPONSE_BYTES) {
    throw responseTooLarge();
  }
  if (!response.body) return '';

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw responseTooLarge();
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof XApiError) throw error;
    throw new XApiError('Network error reading the Xquik API response.', 503);
  }

  const body = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(body);
}

function responseTooLarge(): XApiError {
  return new XApiError('Xquik API response exceeded the size limit.', 502);
}

function normalizeAuthor(author: XquikSearchTweet['author']): XUser | undefined {
  if (!author || typeof author.username !== 'string' || !author.username) return undefined;
  return {
    id: optionalString(author.id) ?? author.username,
    name: optionalString(author.name) ?? author.username,
    username: author.username,
    verified: typeof author.verified === 'boolean' ? author.verified : undefined,
  };
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}
