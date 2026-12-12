import { useEffect, useRef } from 'react';

export function useExampleAudioPrefetch(identity: string, exampleAudioUrl: (source: string) => string | undefined) {
  // Example audio fetched while the pointer rests on its button, kept as Blob
  // URLs for this card. A click then plays from memory instead of starting a
  // download. Only finished fetches are used: playback must start inside the
  // click, so it never waits on one still in flight.
  const prefetchedAudioRef = useRef(new Map<string, string>());
  const prefetchingAudioRef = useRef(new Map<string, AbortController>());

  useEffect(() => {
    const prefetched = prefetchedAudioRef.current;
    const prefetching = prefetchingAudioRef.current;
    return () => {
      prefetched.forEach((blobUrl) => URL.revokeObjectURL(blobUrl));
      prefetched.clear();
      prefetching.forEach(controller => controller.abort());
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
    const controller = new AbortController();
    prefetchingAudioRef.current.set(url, controller);
    const prefetching = prefetchingAudioRef.current;
    void fetch(url, { signal: controller.signal })
      .then((response) => (response.ok ? response.blob() : null))
      .then((blob) => {
        // Dropped if the card changed while the fetch ran.
        if (!blob || controller.signal.aborted) return;
        prefetchedAudioRef.current.set(url, URL.createObjectURL(blob));
      })
      .catch(() => {})
      .finally(() => {
        if (prefetching.get(url) === controller) prefetching.delete(url);
      });
  };

  return { prefetchedAudioRef, prefetchExampleAudio };
}
