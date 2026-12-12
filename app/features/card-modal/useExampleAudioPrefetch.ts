import { useEffect, useRef } from 'react';

export function useExampleAudioPrefetch(identity: string, exampleAudioUrl: (source: string) => string | undefined) {
  // Example audio fetched while the pointer rests on its button, kept as Blob
  // URLs for this card. A click then plays from memory instead of starting a
  // download. Only finished fetches are used: playback must start inside the
  // click, so it never waits on one still in flight.
  const prefetchedAudioRef = useRef(new Map<string, string>());
  const prefetchingAudioRef = useRef(new Set<string>());

  useEffect(() => {
    const prefetched = prefetchedAudioRef.current;
    const prefetching = prefetchingAudioRef.current;
    return () => {
      prefetched.forEach((blobUrl) => URL.revokeObjectURL(blobUrl));
      prefetched.clear();
      prefetching.clear();
    };
  }, [identity]);

  const prefetchExampleAudio = (target: EventTarget | null) => {
    const button = target instanceof Element ? target.closest<HTMLButtonElement>('.audio-btn') : null;
    const source = button?.dataset.src;
    if (!source) return;
    const url = exampleAudioUrl(source);
    if (!url) return;
    if (prefetchedAudioRef.current.has(url) || prefetchingAudioRef.current.has(url)) return;
    prefetchingAudioRef.current.add(url);
    const prefetching = prefetchingAudioRef.current;
    void fetch(url)
      .then((response) => (response.ok ? response.blob() : null))
      .then((blob) => {
        // Dropped if the card changed while the fetch ran.
        if (!blob || prefetchingAudioRef.current !== prefetching || !prefetching.has(url)) return;
        prefetchedAudioRef.current.set(url, URL.createObjectURL(blob));
      })
      .catch(() => {})
      .finally(() => prefetching.delete(url));
  };

  return { prefetchedAudioRef, exampleAudioUrl, prefetchExampleAudio };
}
