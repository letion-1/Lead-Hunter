// Lets `node --test` load the app's TypeScript modules, which import siblings
// without a file extension (the Next.js convention). Node strips the types itself.
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (specifier.startsWith(".") && !/\.[cm]?[jt]sx?$/.test(specifier)) {
        return nextResolve(specifier + ".ts", context);
      }
      throw error;
    }
  },
});
