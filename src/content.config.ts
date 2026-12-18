import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';

const works = defineCollection({
  loader: glob({ pattern: '*.md', base: './src/content/works' }),
  // Skip image() for drafts. Filtering after import leaves a copy of the image in dist.
  schema: ({ image }) =>
    z.union([
      z.object({ draft: z.literal(true) }),
      z.object({
        draft: z.literal(false).default(false),
        title: z.string().trim().min(1),
        image: image(),
        imageAlt: z.string().trim().min(1),
        order: z.number().int().positive(),
      }),
    ]),
});

export const collections = { works };
