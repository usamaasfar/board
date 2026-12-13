import { getTerminalColorMode, parseColor, styleText, type TextStyle } from "@earendil-works/pi-tui";

export const colorMode = getTerminalColorMode();
export const paint = (style: TextStyle) => (text: string) => styleText(text, style, colorMode);

// Design: no theme variants and no background colors; the terminal's background shows through everywhere.
/** Neutrals for everything. Green and red only for outcomes; amber only for work under way. */
export const palette = {
  white: parseColor("#ededed"),
  gray: parseColor("#a0a0a0"),
  dim: parseColor("#6b6b6b"),
  line: parseColor("#3a3a3a"),
  green: parseColor("#46a758"),
  red: parseColor("#e5484d"),
  amber: parseColor("#f5a524"),
};

/** All colors, shared by the TUI and the start screen. */
export const theme = {
  strong: paint({ fg: palette.white, bold: true }),
  text: paint({ fg: palette.white }),
  muted: paint({ fg: palette.gray }),
  dim: paint({ fg: palette.dim }),
  line: paint({ fg: palette.line }),
  green: paint({ fg: palette.green }),
  red: paint({ fg: palette.red }),
  amber: paint({ fg: palette.amber }),
};
