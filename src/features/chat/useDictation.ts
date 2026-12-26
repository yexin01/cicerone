/**
 * Voice input where the browser can turn speech into text. Off until asked for; the browser may
 * send the audio to its maker's speech service, which the interface says while listening.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

interface Alternative {
  transcript: string;
}

interface Result {
  isFinal: boolean;
  0?: Alternative;
}

interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: { resultIndex: number; results: ArrayLike<Result> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type RecognitionClass = new () => Recognition;

function recognitionClass(): RecognitionClass | undefined {
  const scope = window as unknown as {
    SpeechRecognition?: RecognitionClass;
    webkitSpeechRecognition?: RecognitionClass;
  };
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition;
}

/**
 * Chrome for Android marks every guess as final in continuous mode ("museums", "museums near", ...),
 * which would all end up in the message. There, listening ends with the sentence instead.
 */
const canListenOn = () => !/android/i.test(navigator.userAgent);

const PROBLEMS: Record<string, string> = {
  'not-allowed': 'The microphone is blocked. Allow it in your browser to dictate.',
  'service-not-allowed': 'This browser does not allow dictation here.',
  'audio-capture': 'No microphone was found.',
  network: 'Dictation needs a connection to the speech service.',
  'language-not-supported': 'Dictation does not support your browser’s language.',
};

export interface Dictation {
  supported: boolean;
  listening: boolean;
  /** Words still being recognised. */
  hearing: string;
  problem: string | null;
  start: () => void;
  /** The traveler is done speaking: what was heard is still delivered. */
  finish: () => void;
  /** Ends at once, dropping words not yet final. */
  stop: () => void;
}

export function useDictation(onText: (text: string) => void): Dictation {
  const [supported] = useState(() => recognitionClass() !== undefined);
  const [listening, setListening] = useState(false);
  const [hearing, setHearing] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const current = useRef<Recognition | null>(null);
  const deliver = useRef(onText);
  useEffect(() => {
    deliver.current = onText;
  });

  const finish = useCallback(() => current.current?.stop(), []);

  const stop = useCallback(() => {
    const recognition = current.current;
    current.current = null;
    recognition?.abort();
    setListening(false);
    setHearing('');
  }, []);

  const start = useCallback(() => {
    const Recognizer = recognitionClass();
    if (!Recognizer || current.current) return;
    const recognition = new Recognizer();
    recognition.lang = navigator.language;
    recognition.continuous = canListenOn();
    recognition.interimResults = true;
    // a session that was ended can still report: it no longer counts
    const live = () => current.current === recognition;
    recognition.onresult = ({ resultIndex, results }) => {
      if (!live()) return;
      let done = '';
      let pending = '';
      for (let i = resultIndex; i < results.length; i++) {
        const result = results[i];
        const text = result?.[0]?.transcript.trim();
        if (!result || !text) continue;
        if (result.isFinal) done += ` ${text}`;
        else pending += ` ${text}`;
      }
      // once, so that two results in one report do not overwrite each other
      if (done) deliver.current(done.trim());
      setHearing(pending.trim());
    };
    recognition.onerror = ({ error }) => {
      if (live()) setProblem(PROBLEMS[error] ?? null);
    };
    recognition.onend = () => {
      if (!live()) return;
      current.current = null;
      setListening(false);
      setHearing('');
    };
    setProblem(null);
    try {
      recognition.start();
    } catch {
      setProblem('Dictation could not start.');
      return;
    }
    current.current = recognition;
    setListening(true);
  }, []);

  useEffect(() => () => current.current?.abort(), []);

  return { supported, listening, hearing, problem, start, finish, stop };
}
