/** On a phone, lists and what you pick from them are stacked: bring the picked one into view. */
export function showOnPhone(selector: string): void {
  if (!window.matchMedia("(max-width: 760px)").matches) return;
  // After React has drawn the new choice; pages kept in the background have no size.
  window.setTimeout(() => {
    const target = [...document.querySelectorAll<HTMLElement>(selector)].find(element => element.offsetParent !== null);
    target?.scrollIntoView({ block: "start" });
  }, 60);
}
