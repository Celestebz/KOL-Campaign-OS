const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const { createService, parameters } = require('../services/agentYoutubeData');
const { createRouter } = require('./agentYoutubeData');

test('Maton uses owner credentials and fixed YouTube endpoints; no credential output', async () => {
  let calls = 0;
  const query = createService({
    getSetting: async id => { assert.equal(id, 7); return { api_key: 'PRIVATE', extra_config: '{"connection_id":"connection-7"}' }; },
    fetchImpl: async (url, options) => {
      calls++;
      const u = new URL(url);
      assert.equal(u.origin, 'https://api.maton.ai');
      assert.equal(u.pathname, '/youtube/youtube/v3/search');
      assert.equal(u.searchParams.get('q'), 'brush mower');
      assert.equal(u.searchParams.get('type'), 'video');
      assert.equal(options.headers.Authorization, 'Bearer PRIVATE');
      assert.equal(options.headers['Maton-Connection'], 'connection-7');
      assert.equal(options.redirect, 'error');
      return { ok: true, json: async () => ({ items: [{ id: { videoId: 'video1' } }], nextPageToken: 'next', secret: 'PRIVATE' }) };
    }
  });
  const result = await query(7, 'search', { q: 'brush mower' });
  assert.equal(calls, 1);
  const broken = createService({ getSetting: async () => ({ api_key: 'PRIVATE' }), fetchImpl: async () => { throw new Error('PRIVATE'); } });
  await assert.rejects(broken(7, 'search', { q: 'x' }), e => e.status === 502 && !e.message.includes('PRIVATE'));
  assert.equal(result.data.nextPageToken, 'next');
  assert.equal(result.data.items[0].id.videoId, 'video1');
  assert.ok(!JSON.stringify(result).includes('PRIVATE'));
});

test('lookup validation prevents arbitrary endpoints/parameters and oversize requests', () => {
  for (const [resource, input] of [['proxy', {}], ['search', { q: 'x', key: 'x' }], ['search', { q: ['x'] }], ['search', { q: 'x', maxResults: '51' }], ['channels', { id: 'UC1', forHandle: 'a' }], ['videos', {}]]) {
    assert.throws(() => parameters(resource, input));
  }
  assert.equal(parameters('playlist-items', { playlistId: 'UU1', maxResults: '50' }).path, 'playlistItems');
  assert.equal(parameters('channels', { forHandle: '@example' }).params.get('forHandle'), '@example');
  assert.equal(parameters('videos', { id: 'a,b' }).params.get('id'), 'a,b');
});

test('missing owner settings do not fetch and upstream failures are sanitized without fallback', async () => {
  let calls = 0;
  const missing = createService({ getSetting: async () => null, fetchImpl: async () => { calls++; } });
  await assert.rejects(missing(8, 'search', { q: 'x' }), e => e.status === 409);
  await assert.rejects(missing(null, 'search', { q: 'x' }), e => e.status === 401);
  assert.equal(calls, 0);
  const failing = createService({ getSetting: async () => ({ api_key: 'PRIVATE' }), fetchImpl: async () => {
    calls++; return { ok: false, status: 429, json: async () => ({ error: { message: 'PRIVATE' } }) };
  } });
  await assert.rejects(failing(7, 'search', { q: 'x' }), e => e.status === 429 && !e.message.includes('PRIVATE'));
  assert.equal(calls, 1);
});

test('HTTP route requires an owner, forwards data and rate limits without creating tasks', async () => {
  let calls = 0;
  const app = express();
  app.use((req, res, next) => { if (req.get('Test-Owner')) req.user = { id: Number(req.get('Test-Owner')) }; next(); });
  app.use('/youtube', createRouter({ query: async (id, resource) => { calls++; return { id, resource }; } }));
  await request(app).get('/youtube/search').expect(401);
  for (let i = 0; i < 30; i++) await request(app).get('/youtube/search').set('Test-Owner', '7').expect(200);
  await request(app).get('/youtube/search').set('Test-Owner', '7').expect(429);
  await request(app).get('/youtube/channels').set('Test-Owner', '8').expect(200);
  assert.equal(calls, 31);
  await request(app).post('/youtube/search').set('Test-Owner', '7').expect(404);
  await request(app).head('/youtube/search').set('Test-Owner', '8').expect(405);
  assert.equal(calls, 31);
});
