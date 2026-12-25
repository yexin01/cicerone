/** Reading a phrase aloud with the browser's own voices, where it has one for the language. */

import { useEffect, useRef, useSyncExternalStore } from 'react';

const CODES: Record<string, string> = {
  arabic: 'ar',
  bulgarian: 'bg',
  catalan: 'ca',
  chinese: 'zh',
  croatian: 'hr',
  czech: 'cs',
  danish: 'da',
  dutch: 'nl',
  english: 'en',
  estonian: 'et',
  finnish: 'fi',
  french: 'fr',
  german: 'de',
  greek: 'el',
  hebrew: 'he',
  hindi: 'hi',
  hungarian: 'hu',
  icelandic: 'is',
  indonesian: 'id',
  italian: 'it',
  japanese: 'ja',
  korean: 'ko',
  latvian: 'lv',
  lithuanian: 'lt',
  malay: 'ms',
  mandarin: 'zh',
  norwegian: 'nb',
  polish: 'pl',
  portuguese: 'pt',
  romanian: 'ro',
  russian: 'ru',
  serbian: 'sr',
  slovak: 'sk',
  slovenian: 'sl',
  spanish: 'es',
  swahili: 'sw',
  swedish: 'sv',
  thai: 'th',
  turkish: 'tr',
  ukrainian: 'uk',
  vietnamese: 'vi',
};

/** BCP 47 tag for the first language of the country; `undefined` when it is not one we know. */
export function speechTag(
  languages: readonly string[] | undefined,
  countryCode: string | undefined,
): string | undefined {
  const words = languages?.[0]?.toLocaleLowerCase().split(/[^a-z]+/) ?? [];
  const code = words.map((word) => (Object.hasOwn(CODES, word) ? CODES[word] : undefined)).find(Boolean);
  if (!code) return undefined;
  return countryCode && /^[A-Za-z]{2}$/.test(countryCode) ? `${code}-${countryCode.toUpperCase()}` : code;
}

function synth(): SpeechSynthesis | undefined {
  return typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof window.SpeechSynthesisUtterance === 'function'
    ? window.speechSynthesis
    : undefined;
}

/** A voice for the language, the same region first. */
function voiceFor(tag: string): SpeechSynthesisVoice | undefined {
  const wanted = tag.toLowerCase();
  const language = wanted.split('-')[0]!;
  const voices = synth()?.getVoices() ?? [];
  const tagOf = (voice: SpeechSynthesisVoice) => voice.lang.toLowerCase().replace('_', '-');
  return (
    voices.find((v) => tagOf(v) === wanted) ??
    voices.find((v) => tagOf(v) === language || tagOf(v).startsWith(`${language}-`))
  );
}

function subscribe(onChange: () => void): () => void {
  // Browsers load their voices after the page.
  const speech = synth();
  speech?.addEventListener?.('voiceschanged', onChange);
  return () => speech?.removeEventListener?.('voiceschanged', onChange);
}

/** `undefined` when the browser cannot speak this language, so that no button is offered. */
export function useSpeaker(tag: string | undefined): ((text: string) => void) | undefined {
  const available = useSyncExternalStore(
    subscribe,
    () => tag !== undefined && voiceFor(tag) !== undefined,
    () => false,
  );
  const spoke = useRef(false);
  useEffect(
    () => () => {
      // Nothing goes on talking after the list has been left.
      if (spoke.current) synth()?.cancel();
    },
    [],
  );
  if (!available || !tag) return undefined;
  return (text) => {
    const speech = synth();
    if (!speech) return;
    speech.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = tag;
    const voice = voiceFor(tag);
    if (voice) utterance.voice = voice;
    utterance.rate = 0.9;
    speech.speak(utterance);
    spoke.current = true;
  };
}
