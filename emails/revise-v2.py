#!/usr/bin/env python3
"""Revise the 8 Sparks email templates to world-class Apple level (v2).

Changes, applied to ~/workspace/sparks/emails/*.html:
1. Cartoon row after the wordmark (88px wide, hosted URL) + headline
   padding 32px -> 20px so the rhythm stays calm.
2. Headline 22px -> 24px (Apple's account emails use the larger headline).
3. Grey detail panels (#f5f5f7) replaced with Apple-style plain rows:
   label + value separated by 1px hairlines (security-alert,
   email-changed, phone-changed).
4. MFA emails: the raw ({{ .FactorType }}) is moved out of the sentence
   into a quiet plain detail row, so the sentence reads clean and the
   placeholder stays intact.
5. Header comment gains a Cartoon: line.

Every replacement asserts exactly one occurrence. Placeholders are
verified intact at the end.
"""
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
BASE = "https://sparkes.vercel.app/"
LOGO_IMG = (
    '            <td align="center" style="padding:48px 24px 0 24px;">\n'
    '              <img src="https://sparkes.vercel.app/sparks-wordmark.png" alt="Sparks" width="150" style="display:block;border:0;">\n'
    "            </td>\n"
    "          </tr>"
)

CARTOONS = {
    "security-alert.html": "email-cartoon-shield.png",
    "password-changed.html": "email-cartoon-relieved.png",
    "email-changed.html": "email-cartoon-envelope.png",
    "identity-linked.html": "email-cartoon-linked.png",
    "identity-unlinked.html": "email-cartoon-unlinked.png",
    "mfa-enrolled.html": "email-cartoon-mfa-on.png",
    "mfa-unenrolled.html": "email-cartoon-mfa-off.png",
    "phone-changed.html": "email-cartoon-phone.png",
}

# Placeholders each template must still contain afterwards.
EXPECTED = {
    "security-alert.html": ["{{EVENT_TITLE}}", "{{EVENT_DETAIL}}", "{{EVENT_TIME}}", "{{ACCOUNT_EMAIL}}"],
    "password-changed.html": ["{{ .Email }}"],
    "email-changed.html": ["{{ .OldEmail }}", "{{ .Email }}"],
    "identity-linked.html": ["{{ .Provider }}", "{{ .Email }}"],
    "identity-unlinked.html": ["{{ .Provider }}", "{{ .Email }}"],
    "mfa-enrolled.html": ["{{ .FactorType }}"],
    "mfa-unenrolled.html": ["{{ .FactorType }}"],
    "phone-changed.html": ["{{ .OldPhone }}", "{{ .Phone }}"],
}


def replace_once(text: str, old: str, new: str, label: str, filename: str) -> str:
    n = text.count(old)
    if n != 1:
        print(f"FAIL {filename}: {label} found {n} times, expected 1")
        sys.exit(1)
    return text.replace(old, new)


def hairline_rows(rows):
    """Apple-style plain detail rows: label + value, hairline dividers."""
    parts = [
        '          <tr>\n'
        '            <td align="center" style="padding:24px 24px 0 24px;">\n'
        '              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">\n'
    ]
    for i, (label, value) in enumerate(rows):
        top = "border-top:1px solid #e5e5e5;"
        bottom = "border-bottom:1px solid #e5e5e5;" if i == len(rows) - 1 else ""
        parts.append(
            "                <tr>\n"
            f'                  <td style="{top}{bottom}padding:14px 4px;">\n'
            f'                    <p style="margin:0;font-size:13px;line-height:1.5;color:#6e6e73;">{label}</p>\n'
            f'                    <p style="margin:2px 0 0 0;font-size:15px;line-height:1.5;color:#1d1d1f;">{value}</p>\n'
            "                  </td>\n"
            "                </tr>\n"
        )
    parts.append(
        "              </table>\n"
        "            </td>\n"
        "          </tr>"
    )
    return "".join(parts)


def grey_panel(rows):
    """The v1 grey panel, to be replaced (label, value) pairs."""
    inner = ""
    for i, (label, value) in enumerate(rows):
        gap = 'margin:12px 0 0 0;' if i else "margin:0;"
        inner += (
            f'                    <p style="{gap}font-size:13px;line-height:1.5;color:#6e6e73;">{label}</p>\n'
            f'                    <p style="margin:2px 0 0 0;font-size:14px;line-height:1.5;color:#1d1d1f;">{value}</p>\n'
        )
    return (
        "          <tr>\n"
        '            <td align="center" style="padding:24px 24px 0 24px;">\n'
        '              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f5f5f7;border-radius:12px;">\n'
        "                <tr>\n"
        '                  <td style="padding:16px 20px;">\n'
        + inner
        + "                  </td>\n"
        "                </tr>\n"
        "              </table>\n"
        "            </td>\n"
        "          </tr>"
    )


def mfa_detail_row():
    return (
        "          <tr>\n"
        '            <td align="center" style="padding:20px 24px 0 24px;">\n'
        '              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">\n'
        "                <tr>\n"
        '                  <td style="border-top:1px solid #e5e5e5;border-bottom:1px solid #e5e5e5;padding:14px 4px;">\n'
        '                    <p style="margin:0;font-size:13px;line-height:1.5;color:#6e6e73;">Verification method</p>\n'
        '                    <p style="margin:2px 0 0 0;font-size:15px;line-height:1.5;color:#1d1d1f;">{{ .FactorType }}</p>\n'
        "                  </td>\n"
        "                </tr>\n"
        "              </table>\n"
        "            </td>\n"
        "          </tr>"
    )


PANELS = {
    "security-alert.html": [
        ("What happened", "{{EVENT_DETAIL}}"),
        ("When", "{{EVENT_TIME}}"),
    ],
    "email-changed.html": [
        ("Old email", "{{ .OldEmail }}"),
        ("New email", "{{ .Email }}"),
    ],
    "phone-changed.html": [
        ("Old number", "{{ .OldPhone }}"),
        ("New number", "{{ .Phone }}"),
    ],
}

MFA_SENTENCES = {
    "mfa-enrolled.html": (
        "A second step for signing in ({{ .FactorType }}) was added to your Sparks account. If this was you, you don&rsquo;t need to do anything.",
        "A second step for signing in was added to your Sparks account. If this was you, you don&rsquo;t need to do anything.",
    ),
    "mfa-unenrolled.html": (
        "The second step for signing in ({{ .FactorType }}) was removed from your Sparks account. If this was you, you don&rsquo;t need to do anything.",
        "The second step for signing in was removed from your Sparks account. If this was you, you don&rsquo;t need to do anything.",
    ),
}

for filename, cartoon in CARTOONS.items():
    path = os.path.join(HERE, filename)
    with open(path, encoding="utf-8") as fh:
        text = fh.read()

    # 1. Cartoon row after the wordmark row.
    cartoon_row = (
        LOGO_IMG
        + "\n"
        + "          <tr>\n"
        '            <td align="center" style="padding:28px 24px 0 24px;">\n'
        f'              <img src="{BASE}{cartoon}" alt="" width="88" style="display:block;border:0;">\n'
        "            </td>\n"
        "          </tr>"
    )
    text = replace_once(text, LOGO_IMG, cartoon_row, "logo row", filename)

    # Headline padding 32px -> 20px, headline 22px -> 24px.
    text = replace_once(
        text, 'style="padding:32px 24px 0 24px;"', 'style="padding:20px 24px 0 24px;"', "headline padding", filename
    )
    text = replace_once(text, "font-size:22px;", "font-size:24px;", "headline size", filename)

    # Header comment: Cartoon line after the Logo line.
    logo_line = "  Logo: https://sparkes.vercel.app/sparks-wordmark.png"
    text = replace_once(
        text, logo_line, logo_line + f"\n  Cartoon: {BASE}{cartoon}", "logo comment line", filename
    )

    # 3. Grey panel -> hairline rows.
    if filename in PANELS:
        text = replace_once(
            text, grey_panel(PANELS[filename]), hairline_rows(PANELS[filename]), "grey panel", filename
        )

    # 4. MFA: move the raw factor type out of the sentence.
    if filename in MFA_SENTENCES:
        old_sentence, new_sentence = MFA_SENTENCES[filename]
        text = replace_once(text, old_sentence, new_sentence, "MFA sentence", filename)
        body_row_old = (
            "          <tr>\n"
            '            <td align="center" style="padding:12px 24px 0 24px;">\n'
            f'              <p style="margin:0;font-size:15px;line-height:1.6;color:#1d1d1f;">{new_sentence}</p>\n'
            "            </td>\n"
            "          </tr>"
        )
        text = replace_once(
            text, body_row_old, body_row_old + "\n" + mfa_detail_row(), "MFA detail row", filename
        )

    with open(path, "w", encoding="utf-8") as fh:
        fh.write(text)
    print(f"revised {filename}")

# Verify: placeholders intact, no forbidden content in templates.
for filename, tokens in EXPECTED.items():
    with open(os.path.join(HERE, filename), encoding="utf-8") as fh:
        text = fh.read()
    for token in tokens:
        assert token in text, f"{filename}: placeholder {token} LOST"
    body = text.split("<body", 1)[1]
    for bad in ("<script", "<svg", "gradient", "linear-gradient"):
        assert bad not in body.lower(), f"{filename}: forbidden {bad}"
    assert "f5f5f7" not in body, f"{filename}: grey panel still present"
    assert "font-size:22px" not in text, f"{filename}: headline not bumped"
print("all checks passed: placeholders intact, no script/svg/gradient, no grey panels")
