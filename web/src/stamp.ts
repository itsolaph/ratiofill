// The violet rubber stamp, shared by the live ticket and the proof stubs.
// It only ever records a real result: a simulation on the ticket, a LiteSVM
// run on the proof board.

export type StampWord = "Filled" | "Void";

export const createStamp = (word: StampWord, detail?: string): HTMLElement => {
  const stamp = document.createElement("span");
  stamp.className = `stamp stamp-${word.toLowerCase()}`;
  stamp.setAttribute("role", "img");
  stamp.setAttribute("aria-label", detail ? `Stamped ${word}: ${detail}` : `Stamped ${word}`);
  const text = document.createElement("span");
  text.className = "stamp-word";
  text.textContent = word;
  stamp.append(text);
  return stamp;
};

/** Play the landing once (CSS skips it under reduced motion). */
export const landStamp = (stamp: HTMLElement): void => {
  stamp.classList.remove("is-landing");
  // Restart the animation if the same stamp lands again.
  void stamp.offsetWidth;
  stamp.classList.add("is-landing");
};
