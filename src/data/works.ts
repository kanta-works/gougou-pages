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

// 封面與作者肖像仍由工作桌管理，訪客只在各自的版位看見它們。
export async function getPortfolio() {
  const published = await getWorks();
  const cover = published.find(({ id }) => id === site.cover);
  const portrait = published.find(({ id }) => id === site.portrait);
  const works = published.filter((work) => work !== cover && work !== portrait);
  return { cover, portrait, works };
}
