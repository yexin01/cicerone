/** For "delete everything": the trip being described, and the last question for ideas. */

import { keepText, readText } from './describedText.ts';
import { resetInspireStore, useInspireStore } from './inspireStore.ts';

/** Returns the way back. */
export function clearLandingData(): () => void {
  const text = readText();
  const { form, asked } = useInspireStore.getState();
  keepText('');
  // the question carries the profile it was asked with
  resetInspireStore();
  return () => {
    if (!readText()) keepText(text);
    if (!useInspireStore.getState().asked) useInspireStore.setState({ form, asked });
  };
}
