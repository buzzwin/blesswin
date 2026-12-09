import type { APIRoute } from 'astro';
import { prices } from '../lib/pricing';

export const GET: APIRoute = () =>
  new Response(JSON.stringify(prices, null, 1) + '\n', {
    headers: { 'Content-Type': 'application/json; charset=utf-8' }
  });
