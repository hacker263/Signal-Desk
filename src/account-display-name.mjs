// No provider selector is approved here. An adapter with independently verified
// rendered markup may supply evidence about one exact, read-only profile field.
// Do not use this helper against a page dump or a list of general visible text.
const permittedLabel = /^(?:account display name|full name)$/i;
const word = String.raw`\p{L}\p{M}*(?:\p{L}\p{M}*|[’'-](?=\p{L}))*`;
const namePattern = new RegExp(String.raw`^${word}(?: ${word}){0,5}$`, 'u');
const notAName = /^(?:(?:account|profile|customer|user|player|member|signed in|logged in|log in|sign in|welcome|deposit|betway|unknown)(?: |$)|(?:display name|full name|not available|not set|name withheld)$)/i;

/** Select a visible full name only from the caller's verified signed-in field. */
export function visibleAccountDisplayName({ signedIn, verifiedField, matches } = {}) {
  if (signedIn !== true || !verifiedField || typeof verifiedField.key !== 'string' ||
      !verifiedField.key || typeof verifiedField.label !== 'string' ||
      !permittedLabel.test(verifiedField.label) || !Array.isArray(matches)) return null;

  // The adapter must pre-scope matches to the verified field. Refuse ambiguous
  // controls instead of choosing whichever matching string happens to be first.
  const visible = matches.filter(field => field?.key === verifiedField.key && field.visible === true);
  if (visible.length !== 1) return null;
  const candidate = visible[0];
  if (candidate.label !== verifiedField.label || candidate.readOnly !== true ||
      typeof candidate.text !== 'string' || candidate.text.length > 80 ||
      /[\p{C}\p{Zl}\p{Zp}]/u.test(candidate.text)) return null;
  const text = candidate.text.normalize('NFC').replace(/\p{Zs}+/gu, ' ').trim();
  if ([...text].length < 2 || [...text].length > 48 || !namePattern.test(text) || notAName.test(text)) return null;
  return text;
}
