export function resolveRendererDevUrl(
  isPackaged: boolean,
  nodeEnv: string | undefined,
  devUrl: string | undefined,
): string | undefined {
  if (isPackaged || nodeEnv !== 'development' || !devUrl) {
    return undefined;
  }

  try {
    const url = new URL(devUrl);
    if (
      url.protocol === 'http:' &&
      url.hostname === '127.0.0.1' &&
      !url.username &&
      !url.password
    ) {
      return url.href;
    }
  } catch {
    // Fall back to the bundled renderer.
  }
  return undefined;
}
