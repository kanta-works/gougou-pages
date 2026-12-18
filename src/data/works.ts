import { getCollection, type CollectionEntry } from 'astro:content';
import { site } from './site';

type Entry = CollectionEntry<'works'>;
export type Work = Entry & { data: Extract<Entry['data'], { draft: false }> };

export async function getWorks() {
  const entries = await getCollection('works');
  return entries
    .filter((work): work is Work => !work.data.draft)
    .sort((a, b) => a.data.order - b.data.order || a.id.localeCompare(b.id));
}

export function portrait(works: Work[]) {
  return works.find(({ id }) => id === site.portrait);
}
