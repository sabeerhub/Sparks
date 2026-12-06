#!/usr/bin/env python3
"""Build emails/preview.html — renders every Sparks email template
exactly as it will send, with sample values filled in.

The preview inlines the logo as a base64 data URI so it renders
offline; the template files themselves use the hosted URL
(https://sparkes.vercel.app/sparks-wordmark.png). The cartoons are
inlined the same way. Nothing else is changed: the template HTML is
copied verbatim apart from the logo/cartoon URLs and the sample
placeholder values.
"""
import base64
import html
import os

HERE = os.path.dirname(os.path.abspath(__file__))
LOGO_PATH = os.path.join(HERE, "..", "public", "sparks-wordmark.png")
LOGO_URL = "https://sparkes.vercel.app/sparks-wordmark.png"
CARTOON_BASE = "https://sparkes.vercel.app/"
CARTOON_FILES = [
    "email-cartoon-shield.png",
    "email-cartoon-relieved.png",
    "email-cartoon-envelope.png",
    "email-cartoon-linked.png",
    "email-cartoon-unlinked.png",
    "email-cartoon-mfa-on.png",
    "email-cartoon-mfa-off.png",
    "email-cartoon-phone.png",
]

# (file, title, subject, sample placeholder values)
TEMPLATES = [
    (
        "security-alert.html",
        "1. Security alert",
        "Sparks security alert",
        {
            "{{EVENT_TITLE}}": "Several failed sign-in attempts",
            "{{EVENT_DETAIL}}": "Someone tried to sign in to your account 12 times in 10 minutes.",
            "{{EVENT_TIME}}": "6 December 2026, 14:32 WAT",
            "{{ACCOUNT_EMAIL}}": "you@example.com",
        },
    ),
    (
        "password-changed.html",
        "2. Your password was changed",
        "Your password was changed",
        {"{{ .Email }}": "you@example.com"},
    ),
    (
        "email-changed.html",
        "3. Your email address was changed",
        "Your email address was changed",
        {"{{ .OldEmail }}": "old@example.com", "{{ .Email }}": "you@example.com"},
    ),
    (
        "identity-linked.html",
        "4. A new sign-in method was linked",
        "A new sign-in method was linked to your account",
        {"{{ .Provider }}": "Google", "{{ .Email }}": "you@example.com"},
    ),
    (
        "identity-unlinked.html",
        "5. A sign-in method was removed",
        "A sign-in method was removed from your account",
        {"{{ .Provider }}": "Google", "{{ .Email }}": "you@example.com"},
    ),
    (
        "mfa-enrolled.html",
        "6. A new verification method was added",
        "A new verification method was added to your account",
        {"{{ .FactorType }}": "totp"},
    ),
    (
        "mfa-unenrolled.html",
        "7. A verification method was removed",
        "A verification method was removed from your account",
        {"{{ .FactorType }}": "totp"},
    ),
    (
        "phone-changed.html",
        "8. Your phone number was changed",
        "Your phone number was changed",
        {"{{ .OldPhone }}": "+234 800 000 0000", "{{ .Phone }}": "+234 803 123 4567"},
    ),
]

with open(LOGO_PATH, "rb") as fh:
    logo_data_uri = "data:image/png;base64," + base64.b64encode(fh.read()).decode()

cartoon_data_uris = {}
for cartoon_file in CARTOON_FILES:
    with open(os.path.join(HERE, "..", "public", cartoon_file), "rb") as fh:
        cartoon_data_uris[CARTOON_BASE + cartoon_file] = (
            "data:image/png;base64," + base64.b64encode(fh.read()).decode()
        )

sections = []
for filename, title, subject, samples in TEMPLATES:
    with open(os.path.join(HERE, filename), encoding="utf-8") as fh:
        template_html = fh.read()
    # Strip the leading <!-- ... --> file header comment so the
    # preview shows only what the recipient will see.
    if template_html.startswith("<!doctype html>"):
        body_start = template_html.index("<!--", len("<!doctype html>"))
        body_end = template_html.index("-->", body_start) + len("-->")
        template_html = template_html[: body_start] + template_html[body_end:]
    rendered = template_html.replace(LOGO_URL, logo_data_uri)
    for cartoon_url, cartoon_uri in cartoon_data_uris.items():
        rendered = rendered.replace(cartoon_url, cartoon_uri)
    for token, value in samples.items():
        rendered = rendered.replace(token, value)
    # Any placeholder left unfilled would show up raw — fail loudly.
    assert "{{" not in rendered, f"unfilled placeholder in {filename}"
    sections.append(
        f'<h2 style="margin:48px 0 4px 0;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;font-size:17px;font-weight:600;color:#1d1d1f;">{html.escape(title)}</h2>\n'
        f'<p style="margin:0 0 12px 0;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;font-size:13px;color:#6e6e73;">Subject: {html.escape(subject)} &middot; File: <code>{html.escape(filename)}</code></p>\n'
        f'<div style="border:1px solid #e5e5e5;border-radius:12px;overflow:hidden;">'
        f'<iframe srcdoc="{html.escape(rendered, quote=True)}" style="display:block;width:100%;border:0;" scrolling="no"></iframe>'
        f"</div>"
    )

preview = f"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Sparks emails — preview</title>
</head>
<body style="margin:0;padding:0;background-color:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1d1d1f;">
  <div style="max-width:680px;margin:0 auto;padding:32px 16px 64px 16px;">
    <h1 style="margin:0;font-size:24px;font-weight:700;letter-spacing:-0.3px;">Sparks emails</h1>
    <p style="margin:12px 0 0 0;font-size:15px;line-height:1.6;color:#6e6e73;">Every template below is the real email, exactly as it will send. Names, emails and numbers are sample values for preview only &mdash; the real emails fill them in from the account. The logo and cartoons are inlined here so they show offline; the templates themselves load them from sparkes.vercel.app.</p>
    {''.join(sections)}
  </div>
  <script>
    // Size each email frame to its content so nothing scrolls inside.
    document.querySelectorAll('iframe').forEach(function (frame) {{
      frame.addEventListener('load', function () {{
        try {{
          frame.style.height = frame.contentDocument.body.scrollHeight + 'px';
        }} catch (e) {{ /* cross-origin — leave the default height */ }}
      }});
    }});
  </script>
</body>
</html>
"""

with open(os.path.join(HERE, "preview.html"), "w", encoding="utf-8") as fh:
    fh.write(preview)
print("preview.html written,", len(TEMPLATES), "templates")
