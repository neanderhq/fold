import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2";
import { resolveAuthBaseURL } from "./auth-base-url";

export function mailConfigured() {
  return Boolean(process.env.AWS_REGION && process.env.AWS_SES_CONFIGURATION_SET && process.env.NEANDER_EMAIL_FROM && resolveAuthBaseURL());
}

type Message = { to: string; subject: string; text: string; html?: string };
export type MailOutcome = "accepted" | "rejected" | "uncertain";

export async function sendMail(message: Message): Promise<MailOutcome> {
  if (!mailConfigured()) return "rejected";
  const fixture = process.env.FOLD_TEST_SES_ENDPOINT;
  if (fixture && (!/^http:\/\/(127\.0\.0\.1|localhost|host\.docker\.internal):\d+$/.test(fixture) ||
      !["localhost", "127.0.0.1"].includes(new URL(resolveAuthBaseURL()!).hostname))) return "rejected";
  const client = new SESv2Client({ region: process.env.AWS_REGION, maxAttempts: 1, endpoint: fixture });
  try {
    const result = await client.send(new SendEmailCommand({
      FromEmailAddress: process.env.NEANDER_EMAIL_FROM,
      ConfigurationSetName: process.env.AWS_SES_CONFIGURATION_SET,
      Destination: { ToAddresses: [message.to] },
      Content: { Simple: {
        Subject: { Data: message.subject, Charset: "UTF-8" },
        Body: { Text: { Data: message.text, Charset: "UTF-8" },
          ...(message.html ? { Html: { Data: message.html, Charset: "UTF-8" } } : {}) },
      } },
    }), { abortSignal: AbortSignal.timeout(10_000) });
    return result.MessageId ? "accepted" : "uncertain";
  } catch (error) {
    const metadata = (error as { $metadata?: { httpStatusCode?: number; requestId?: string } }).$metadata;
    const status = metadata?.httpStatusCode;
    return metadata?.requestId && status && status >= 400 && status < 500 && status !== 408 ? "rejected" : "uncertain";
  } finally {
    client.destroy();
  }
}
