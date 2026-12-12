export type HandbookCollection = Readonly<{
  key: 'nursery' | 'life';
  title: string;
  base: string;
  home: string;
  saved: string;
  seenKey: string;
  lastKey: string;
}>;
export const nursery: HandbookCollection;
export const life: HandbookCollection;
export const collections: readonly HandbookCollection[];
export function forSlug(slug: string): HandbookCollection;
