// backend/src/util/ref.ts — public reference format, e.g. WL-000123 [D-14],
// plus the public links built from report ids and volunteer tokens.
import { config } from '../config.js';

export const toRef = (id: number | string): string =>
  `WL-${String(id).padStart(6, '0')}`;

/** Public PWA tracking page for a report. */
export const trackingUrl = (id: number | string): string => `${config.publicBaseUrl}/r/${id}`;

/** Volunteer email action link (GET confirm page, see volunteers_tokens.ts). */
export const volunteerLink = (action: 'verify' | 'unsubscribe', token: string): string =>
  `${config.apiPublicUrl}/api/v1/volunteers/${action}?token=${token}`;
