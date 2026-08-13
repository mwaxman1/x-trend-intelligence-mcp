import assert from 'node:assert/strict';
import test from 'node:test';

import { extractAuthContext } from '../dist/index.js';
import { XquikApiClient } from '../dist/lib/xquik-api.js';

test('extractAuthContext preserves direct X API authentication', () => {
  assert.deepEqual(extractAuthContext({ authorization: 'Bearer x-token' }), {
    source: 'x-api',
    token: 'x-token',
  });
});

test('extractAuthContext selects the dedicated Xquik credential', () => {
  assert.deepEqual(
    extractAuthContext({
      'x-data-source': 'XQUIK',
      'x-xquik-api-key': 'xquik-token',
      authorization: 'Bearer x-token',
    }),
    {
      source: 'xquik',
      token: 'xquik-token',
    },
  );
});

test('XquikApiClient sends bounded search parameters and maps the response', async (context) => {
  const originalFetch = globalThis.fetch;
  context.after(() => {
    globalThis.fetch = originalFetch;
  });

  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin, 'https://xquik.com');
    assert.equal(url.pathname, '/api/v1/x/tweets/search');
    assert.equal(url.searchParams.get('q'), 'typescript');
    assert.equal(url.searchParams.get('limit'), '25');
    assert.equal(url.searchParams.get('cursor'), 'next-page');
    assert.equal(url.searchParams.get('sinceTime'), '2026-08-01T00:00:00Z');
    assert.equal(url.searchParams.get('untilTime'), '2026-08-02T00:00:00Z');
    assert.equal(init?.headers?.['x-api-key'], 'xquik-token');
    assert.ok(init?.signal instanceof AbortSignal);

    return Response.json({
      tweets: [
        {
          id: '123',
          text: 'TypeScript update',
          createdAt: '2026-08-01T12:00:00Z',
          author: { id: '456', name: 'Ada', username: 'ada', verified: true },
          likeCount: 8,
          retweetCount: 3,
        },
      ],
      has_next_page: true,
      next_cursor: 'following-page',
    });
  };

  const client = new XquikApiClient('xquik-token');
  assert.deepEqual(client.getDataSourceDetails(), {
    name: 'Xquik tweet search',
    endpoint: 'GET /api/v1/x/tweets/search',
    limitations: ['Profile timelines, tweet lookup, and trends require direct X API mode'],
  });
  const result = await client.searchRecentTweets('typescript', {
    maxResults: 25,
    nextToken: 'next-page',
    startTime: '2026-08-01T00:00:00Z',
    endTime: '2026-08-02T00:00:00Z',
  });

  assert.equal(result.data?.[0]?.author_id, '456');
  assert.equal(result.data?.[0]?.public_metrics?.like_count, 8);
  assert.equal(result.meta?.next_token, 'following-page');
  assert.equal(result.includes?.users?.[0]?.username, 'ada');
});

test('XquikApiClient rejects oversized responses before parsing', async (context) => {
  const originalFetch = globalThis.fetch;
  context.after(() => {
    globalThis.fetch = originalFetch;
  });

  globalThis.fetch = async () => new Response('{}', {
    headers: { 'content-length': String(5 * 1024 * 1024 + 1) },
  });

  const client = new XquikApiClient('xquik-token');
  await assert.rejects(
    client.searchRecentTweets('typescript'),
    { message: 'Xquik API response exceeded the size limit.', status: 502 },
  );
});

test('XquikApiClient rejects malformed search responses', async (context) => {
  const originalFetch = globalThis.fetch;
  context.after(() => {
    globalThis.fetch = originalFetch;
  });

  globalThis.fetch = async () => Response.json({ tweets: null });

  const client = new XquikApiClient('xquik-token');
  await assert.rejects(
    client.searchRecentTweets('typescript'),
    { message: 'Xquik API returned an invalid search response.', status: 502 },
  );
});
