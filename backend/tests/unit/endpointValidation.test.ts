import { describe, expect, it } from '@jest/globals';
import request from 'supertest';
import { createApp } from '../../src/app.js';

// Validation paths that exit before any database query. Endpoint behaviour
// past the validation boundary needs live PostGIS and stays in the integration suite.
const app = createApp();

describe('endpoint validation characterization (RR-LD-001 AC1/AC3, RR-LD-004 AC1, RR-LD-006 AC1)', () => {
  it('nearby rejects non-finite coordinates with 400, never a 500', async () => {
    const res = await request(app).get('/api/v1/reports/nearby?lat=1e999&lng=174.77');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_failed');
  });

  it('report intake rejects bad enum and out-of-range NZ coordinates', async () => {
    const badCategory = await request(app).post('/api/v1/reports')
      .field('category', 'river').field('severity', 'minor').field('lat', '-41.29').field('lng', '174.78');
    expect(badCategory.status).toBe(400);
    expect(badCategory.body.error.code).toBe('validation_failed');

    const badCoords = await request(app).post('/api/v1/reports')
      .field('category', 'berm').field('severity', 'minor').field('lat', '-20').field('lng', '174.78');
    expect(badCoords.status).toBe(400);
  });

  it('report intake rejects a contact that is neither email nor NZ mobile', async () => {
    const res = await request(app).post('/api/v1/reports')
      .field('category', 'berm').field('severity', 'minor').field('lat', '-41.29').field('lng', '174.78')
      .field('reporter_contact', 'not-a-contact');
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain('email or NZ mobile');
  });

  it('list filters reject invalid enum values before query construction reaches the database', async () => {
    const res = await request(app).get('/api/v1/reports?status=not_a_status');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_failed');
  });
});
