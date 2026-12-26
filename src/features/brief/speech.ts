/** Reading a phrase aloud with the browser's own voices, where it has one for the language. */

import { useEffect, useRef, useSyncExternalStore } from 'react';

/** Codes that browsers use for one language, by the one they are compared under. */
const SAME: Record<string, string> = { no: 'nb', nn: 'nb', tl: 'fil', iw: 'he', in: 'id' };

interface Spoken {
  language: string;
  region: string | undefined;
}

/** What is spoken: "pt_BR" and "pt-BR" are one, and "zh-HK" is Cantonese, which Mandarin voices cannot read. */
function spoken(tag: string, countryCode?: string): Spoken | undefined {
  const [, language, region] =
    /^([a-z]{2,3})(?:[-_][a-z]{4})?(?:[-_]([a-z]{2}|\d{3})(?![a-z\d]))?/i.exec(tag) ?? [];
  if (!language) return undefined;
  const code = language.toLowerCase();
  const where = (region ?? countryCode)?.toUpperCase();
  if (code === 'yue' || (code === 'zh' && (where === 'HK' || where === 'MO'))) {
    return { language: 'yue', region: where };
  }
  return { language: SAME[code] ?? code, region: where };
}

function synth(): SpeechSynthesis | undefined {
  return typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof window.SpeechSynthesisUtterance === 'function'
    ? window.speechSynthesis
    : undefined;
}

/** A voice for the language, that of the region first. */
function voiceFor(wanted: Spoken): SpeechSynthesisVoice | undefined {
  const voices = (synth()?.getVoices() ?? []).flatMap((voice) => {
    const speaks = spoken(voice.lang);
    return speaks?.language === wanted.language ? [{ voice, region: speaks.region }] : [];
  });
  return (voices.find(({ region }) => region === wanted.region) ?? voices[0])?.voice;
}

function subscribe(onChange: () => void): () => void {
  // Browsers load their voices after the page.
  const speech = synth();
  speech?.addEventListener?.('voiceschanged', onChange);
  return () => speech?.removeEventListener?.('voiceschanged', onChange);
}

/**
 * Reads text in the language `tag` as it is spoken in the country. `undefined` when the language is not
 * known or the browser cannot speak it, so that no button is offered.
 */
export function useSpeaker(
  tag: string | undefined,
  countryCode: string | undefined,
): ((text: string) => void) | undefined {
  const wanted = tag ? spoken(tag, countryCode) : undefined;
  const available = useSyncExternalStore(
    subscribe,
    () => wanted !== undefined && voiceFor(wanted) !== undefined,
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
  if (!available || !wanted) return undefined;
  return (text) => {
    const speech = synth();
    const voice = voiceFor(wanted);
    if (!speech || !voice) return;
    speech.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = voice.lang;
    utterance.voice = voice;
    utterance.rate = 0.9;
    speech.speak(utterance);
    spoke.current = true;
  };
}
