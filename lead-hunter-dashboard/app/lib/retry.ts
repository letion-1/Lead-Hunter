// Saving finished work when the connection drops: try again for a few minutes instead of
// losing a picture or clip that was already made (and paid for).
const WAITS = [2, 5, 15, 30, 60, 60, 120]; // seconds, about 5 minutes in all

export async function patiently<T>(work: () => Promise<T>, waits: number[] = WAITS): Promise<T> {
  for (let n = 0; ; n++) {
    try { return await work(); } catch (error) {
      if (n >= waits.length) throw error;
      await new Promise(resolve => setTimeout(resolve, waits[n] * 1000));
    }
  }
}
