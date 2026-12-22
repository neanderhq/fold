type AlertEmail = {
  subject: string;
  instruction: string;
  action: { label: string; url: string } | { code: string };
  footer: string;
};

function escapeHtml(value: string) {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;")
    .replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/'/g, "&#39;");
}

export function alertEmail({ subject, instruction, action, footer }: AlertEmail) {
  const primaryAction = "code" in action
    ? `<p style="margin:0;color:#192b40;font-size:28px;font-weight:700;line-height:1.5;letter-spacing:0.08em;overflow-wrap:anywhere">${escapeHtml(action.code)}</p>`
    : `<table role="presentation" cellspacing="0" cellpadding="0"><tr><td bgcolor="#192b40" style="background:#192b40;border-radius:8px;text-align:center">
         <a href="${escapeHtml(action.url)}" style="display:inline-block;border:1px solid #192b40;border-radius:8px;padding:12px 22px;color:#ffffff;font-size:16px;line-height:1.5;font-weight:700;text-decoration:none">${escapeHtml(action.label)}</a>
       </td></tr></table>`;
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;padding:0;background:#ffffff;color:#18181b;font-family:Arial,sans-serif;-webkit-text-size-adjust:100%">
<div aria-hidden="true" style="display:none;max-height:0;overflow:hidden;mso-hide:all">${escapeHtml(instruction)}</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#ffffff">
  <tr><td align="center" style="padding:32px 20px 48px">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px">
      <tr><td style="padding:0 0 28px;border-bottom:1px solid #d5e0ed">
        <table role="presentation" cellspacing="0" cellpadding="0"><tr>
          <td aria-hidden="true" style="padding-right:12px">
            <table role="presentation" width="26" cellspacing="0" cellpadding="0" style="border:3px solid #192b40;border-radius:4px"><tr><td height="7"></td><td width="7" style="border-left:2px solid #192b40;border-bottom:2px solid #192b40"></td></tr><tr><td colspan="2" style="padding:5px 4px"><table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td height="5" style="border-top:2px solid #192b40;border-bottom:2px solid #192b40"></td></tr></table></td></tr></table>
          </td>
          <td style="color:#192b40;font-size:28px;line-height:1.2;font-weight:700;letter-spacing:-1px">Neander Form Builder</td>
        </tr></table>
      </td></tr>
      <tr><td style="padding:40px 0 28px;overflow-wrap:anywhere">
        <h1 style="margin:0 0 20px;font-size:32px;line-height:1.2;letter-spacing:-1px;font-weight:700">${escapeHtml(subject)}</h1>
        <p style="margin:0;color:#52525b;font-size:16px;line-height:1.6">${escapeHtml(instruction)}</p>
      </td></tr>
      <tr><td bgcolor="#eaf3ff" style="padding:24px;background:#eaf3ff;border-radius:12px">${primaryAction}</td></tr>
      <tr><td style="padding:24px 0 0;color:#52525b;font-size:14px;line-height:1.6;overflow-wrap:anywhere">${escapeHtml(footer)}</td></tr>
    </table>
  </td></tr>
</table>
</body>
</html>`;
}
