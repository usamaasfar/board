/** Who rooms' commits are by, and whether that's the developer's Git identity. */
export type Author = { name: string; email: string; fromGit: boolean };

/** `Name <email>`, and without the developer's Git identity, how to set it. */
export function authorNote(author: Author, cwd: string): string {
  const who = `${author.name} <${author.email}>`;
  if (author.fromGit) return who;
  return `${who}: no Git user.name and user.email for ${cwd}. Set them with git config, then run board restart.`;
}
