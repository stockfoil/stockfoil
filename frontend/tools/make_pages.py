#!/usr/bin/env python3
"""Writes the v1.5 pages (verify, build, vault) around one shared shell, so the header and footer stay identical.
usage: python3 tools/make_pages.py   (from frontend/)"""
from pathlib import Path
import re
here = Path(__file__).resolve().parent.parent
app = (here / "app.html").read_text()
icons = re.search(r'(<a class="iconlink" href="https://x.com/stockfoil".*?</a>\s*<a class="iconlink" href="https://github.com/stockfoil".*?</a>\s*<a class="iconlink" href="https://www.npmjs.com/~stockfoil".*?</a>)', app, re.S).group(1)
chip = re.search(r'(<div class="cachip soon" id="caChip".*?</div>)', app, re.S).group(1)

PAGES = {
  "verify": ("Match the halves", "Check any rebalance yourself: your browser re-hashes the clerks' published reasoning and compares it with the hash stored on chain."),
  "build": ("Build your index", "Make your own basket from the names the vault can hold, under the same laws, and see how it would have done."),
  "vault": ("The vault", "Deposit USDG or take your share out, from your own wallet. Live numbers from Robinhood Chain mainnet."),
}
NAV = [("verify", "/verify", "Verify"), ("build", "/build", "Build"), ("vault", "/vault", "Vault"), ("app", "/app", "Counting house")]

def shell(key, body, script):
    title, desc = PAGES[key]
    nav = "".join(f'<a href="{h}"{" aria-current=\"page\"" if k == key else ""}>{t}</a>' for k, h, t in NAV)
    return f'''<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" href="favicon.svg" type="image/svg+xml">
<link rel="icon" href="favicon-32.png" type="image/png" sizes="32x32">
<link rel="apple-touch-icon" href="apple-touch-icon.png">
<title>Stockfoil · {title}</title>
<meta name="description" content="{desc}">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=DM+Sans:opsz,wght@9..40,400;9..40,500&family=Space+Grotesk:wght@400;500&family=Space+Mono:wght@400;700&display=swap" rel="stylesheet">
<link rel="stylesheet" href="style.css?v=3">
<link rel="stylesheet" href="pages.css?v=4">
</head>
<body class="pg pg-{key}">
<header class="pg-top">
  <a class="brand" href="/" aria-label="Stockfoil, back to the front page"><img class="mark" src="assets/logo-mark.svg" alt="" width="28" height="28"><strong>Stockfoil</strong><span class="ver">v1.5</span></a>
  <nav class="pg-nav" aria-label="Pages">{nav}</nav>
  <div class="pg-right">
    {chip}
    {icons}
  </div>
</header>
<main class="pg-main">
{body}
</main>
<footer class="pg-foot"><p>Stockfoil v1.5 · Robinhood Chain mainnet · internally reviewed, no third-party audit yet. Nothing here is investment advice. $FOIL is the community token; it is not a share of the vault.</p><p><a href="/">Home</a> · <a href="/verify">Verify</a> · <a href="/build">Build</a> · <a href="/vault">Vault</a> · <a href="/app">Counting house</a> · <a href="https://x.com/stockfoil" target="_blank" rel="noopener">X</a> · <a href="https://github.com/stockfoil" target="_blank" rel="noopener">GitHub</a></p></footer>
<script src="ca.js?v=2"></script>
<script src="{script}?v=2"></script>
</body>
</html>
'''

for key in PAGES:
    body = (here / "tools" / "pages" / f"{key}.body.html").read_text()
    (here / f"{key}.html").write_text(shell(key, body, f"{key}.js"))
    print("wrote", key + ".html")
