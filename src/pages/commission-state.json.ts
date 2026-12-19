import type { APIRoute } from 'astro';
import commission from '../data/commission';

export const GET: APIRoute = () => {
  const { open, revision } = commission;
  return Response.json({ open, revision });
};
