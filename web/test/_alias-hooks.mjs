const WEB_ENGINE = /\/web\/engine\/([a-z0-9-]+\.mjs)$/;
export async function resolve(specifier, context, next) {
  const r = await next(specifier, context).catch((e) => {
    const u = context.parentURL ? new URL(specifier, context.parentURL).href : specifier;
    const m = WEB_ENGINE.exec(u);
    if (!m) throw e;
    return { url: u.replace(WEB_ENGINE, '/engine/$1'), shortCircuit: true };
  });
  return r;
}
