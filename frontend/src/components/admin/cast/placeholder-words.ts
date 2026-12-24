import { CAST_PLACEHOLDERS, type CastPlaceholder } from "@/lib/cast/placeholders";

type Label = (name: CastPlaceholder) => string;

/** `{team_a}` as the reader sees it: `{Left team name}`. */
export function toWords(text: string, label: Label): string {
  return text.replace(/\{([a-z_]+)\}/g, (token, name: string) =>
    (CAST_PLACEHOLDERS as readonly string[]).includes(name)
      ? `{${label(name as CastPlaceholder)}}`
      : token
  );
}

/** Back to the document. A name that is only half typed stays plain text until it is whole. */
export function fromWords(text: string, label: Label): string {
  return text.replace(/\{([^{}]+)\}/g, (token, words: string) => {
    const name = CAST_PLACEHOLDERS.find((candidate) => label(candidate) === words);
    return name ? `{${name}}` : token;
  });
}
