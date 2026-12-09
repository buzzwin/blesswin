import type { APIRoute } from 'astro';
import { pricesMarkdown } from '../lib/pricing';

export const GET: APIRoute = () =>
  new Response(pricesMarkdown(), {
    headers: { 'Content-Type': 'text/markdown; charset=utf-8' }
  });
