#!/usr/bin/env python3
"""Generate lazy unicode-range-scoped WOFF2 math/subscript fallback fonts.

Subsets DejaVu Sans Mono (strict 0.602em monospace, matching JetBrains Mono's
0.600em advance width within 0.3%) and DejaVu Sans (for remaining math symbols
absent from both JetBrains Mono and DejaVu Sans Mono) exclusively for Unicode
math, subscript, superscript, Greek, arrow, and technical blocks missing from
ui/src/fonts/JetBrainsMono-Regular.woff2.

Usage (requires fontTools + brotli):
  python3 ui/scripts/build_math_fallback_fonts.py
"""
from __future__ import annotations

import os
import sys
from pathlib import Path
from fontTools.subset import main as subset_main
from fontTools.ttLib import TTFont

REPO_ROOT = Path(__file__).resolve().parents[2]
FONTS_DIR = REPO_ROOT / "ui" / "src" / "fonts"
JB_REGULAR = FONTS_DIR / "JetBrainsMono-Regular.woff2"
DEJAVU_DIR = Path(os.environ.get("DEJAVU_FONT_DIR", "/usr/share/fonts/truetype/dejavu"))

# Focused scientific/mathematical/terminal Unicode blocks (excludes Coptic
# U+03E2-03EF and non-subscript phonetic IPA U+1D00-1D2B / U+1D80-1DBF).
MATH_BLOCKS: tuple[tuple[int, int], ...] = (
    (0x0370, 0x03E1),  # Greek and Coptic (Greek subset only)
    (0x03F0, 0x03FF),  # Greek symbol variants (ϰ, ϱ, ϵ, ...)
    (0x1D2C, 0x1D7F),  # Phonetic Extensions modifiers & subscripts (ᵢ ᵣ ᵤ ᵥ ᵦ ᵧ ᵨ ᵩ ᵪ ...)
    (0x2070, 0x209F),  # Superscripts & Subscripts (⁰..⁹, ₀..₉, ₐ ₑ ₒ ₓ ₔ ₕ ₖ ₗ ₘ ₙ ₚ ₛ ₜ)
    (0x2100, 0x214F),  # Letterlike Symbols (ℂ ℍ ℕ ℙ ℚ ℝ ℤ ℏ ℓ ℵ ...)
    (0x2190, 0x21FF),  # Arrows
    (0x2200, 0x22FF),  # Mathematical Operators
    (0x2300, 0x23FF),  # Miscellaneous Technical (⌈ ⌉ ⌊ ⌋ ...)
    (0x27C0, 0x27EF),  # Misc Mathematical Symbols-A (⟨ ⟩ ⟦ ⟧ ...)
    (0x2980, 0x29FF),  # Misc Mathematical Symbols-B
    (0x2A00, 0x2AFF),  # Supplemental Mathematical Operators
    (0x1D400, 0x1D7FF),  # Mathematical Alphanumeric Symbols (𝔼 𝕏 𝟙 ...)
)


def to_unicode_range(codepoints: list[int]) -> str:
    if not codepoints:
        return ""
    ranges: list[str] = []
    start = prev = codepoints[0]
    for cp in codepoints[1:]:
        if cp == prev + 1:
            prev = cp
        else:
            ranges.append(f"U+{start:04X}" if start == prev else f"U+{start:04X}-{prev:04X}")
            start = prev = cp
    ranges.append(f"U+{start:04X}" if start == prev else f"U+{start:04X}-{prev:04X}")
    return ", ".join(ranges)


def rewrite_family_name(path: Path, family: str, subfamily: str) -> None:
    font = TTFont(str(path))
    name_table = font["name"]
    ps_name = f"{family.replace(' ', '')}-{subfamily.replace(' ', '')}"
    full_name = f"{family} {subfamily}"
    # Preserve license/copyright records (nameID 0, 13, 14) while renaming
    # family/subfamily/full/PostScript identifiers per Bitstream Vera license.
    updates = {
        1: family,
        2: subfamily,
        3: full_name,
        4: full_name,
        6: ps_name,
        16: family,
        17: subfamily,
    }
    for rec in list(name_table.names):
        if rec.nameID in updates:
            name_table.setName(updates[rec.nameID], rec.nameID, rec.platformID, rec.platEncID, rec.langID)
    font.flavor = "woff2"
    font.save(str(path))


def build_subset(src: Path, dst: Path, codepoints: list[int], family: str, subfamily: str) -> None:
    unicodes_arg = ",".join(f"U+{cp:04X}" for cp in codepoints)
    subset_main([
        str(src),
        f"--unicodes={unicodes_arg}",
        f"--output-file={dst}",
        "--flavor=woff2",
        "--no-hinting",
        "--desubroutinize",
        "--name-IDs=*",
        "--drop-tables+=FFTM",
    ])
    rewrite_family_name(dst, family, subfamily)


def main() -> int:
    jb_reg = set(TTFont(str(JB_REGULAR)).getBestCmap().keys())
    djm_reg = set(TTFont(str(DEJAVU_DIR / "DejaVuSansMono.ttf")).getBestCmap().keys())
    djm_bold = set(TTFont(str(DEJAVU_DIR / "DejaVuSansMono-Bold.ttf")).getBestCmap().keys())
    djs_reg = set(TTFont(str(DEJAVU_DIR / "DejaVuSans.ttf")).getBestCmap().keys())
    djs_bold = set(TTFont(str(DEJAVU_DIR / "DejaVuSans-Bold.ttf")).getBestCmap().keys())

    # Intersect Regular & Bold availability so weight 400 and 700 share identical unicode-range.
    djm_both = djm_reg & djm_bold
    djs_both = djs_reg & djs_bold

    mono_cps = sorted(
        cp for lo, hi in MATH_BLOCKS for cp in range(lo, hi + 1)
        if cp in djm_both and cp not in jb_reg
    )
    sym_cps = sorted(
        cp for lo, hi in MATH_BLOCKS for cp in range(lo, hi + 1)
        if cp in djs_both and cp not in jb_reg and cp not in djm_both
    )

    jobs = [
        (DEJAVU_DIR / "DejaVuSansMono.ttf", FONTS_DIR / "PerseaMonoMath-Regular.woff2", mono_cps, "Persea Mono Math", "Regular"),
        (DEJAVU_DIR / "DejaVuSansMono-Bold.ttf", FONTS_DIR / "PerseaMonoMath-Bold.woff2", mono_cps, "Persea Mono Math", "Bold"),
        (DEJAVU_DIR / "DejaVuSans.ttf", FONTS_DIR / "PerseaMonoMathSym-Regular.woff2", sym_cps, "Persea Mono Math", "Regular"),
        (DEJAVU_DIR / "DejaVuSans-Bold.ttf", FONTS_DIR / "PerseaMonoMathSym-Bold.woff2", sym_cps, "Persea Mono Math", "Bold"),
    ]
    for src, dst, cps, fam, sub in jobs:
        build_subset(src, dst, cps, fam, sub)
        print(f"{dst.name:34s}: {len(cps):3d} glyphs, {dst.stat().st_size:6d} bytes ({dst.stat().st_size/1024:.1f} KiB)")

    print("\n/* Mono unicode-range */")
    print(f"unicode-range: {to_unicode_range(mono_cps)};")
    print("\n/* Symbols unicode-range */")
    print(f"unicode-range: {to_unicode_range(sym_cps)};")
    return 0


if __name__ == "__main__":
    sys.exit(main())
