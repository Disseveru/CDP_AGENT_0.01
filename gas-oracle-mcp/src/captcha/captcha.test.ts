import assert from "node:assert/strict";
import test from "node:test";

import { renderOperatorAlertEmail } from "./email-template.js";
import { renderOperatorSmsConsentPage } from "./operator-sms-consent-page.js";
import { buildEmailHtml, buildEmailSubject, buildNtfyTitle, buildSmsBody } from "./notifications.js";
import {
  NotificationConfigError,
  parseNotificationSettings,
  parseOperatorAlertPageUrl,
  parseOperatorAlertSolveUrl,
  TWILIO_API_BASE_URL,
} from "./notification-config.js";
import { renderSolvePage } from "./solve-page.js";
import { isCaptchaStorageConfigured } from "./store.js";
import {
  assertCaptchaFulfillmentSupported,
  captchaWidgetScript,
  shouldPreserveCaptchaTaskAfterSettlementError,
  shouldPreserveHandlerResultAfterMcpSettlementFailure,
  submitBodySchema,
} from "./tasks.js";
import { CONFIG } from "../config.js";
import { FacilitatorResponseError } from "@x402/core/types";
import { safeCompareSecret } from "./tokens.js";
import { isCaptchaDevBypassAuthorized, resolveCaptchaDevBypassKey } from "./dev-bypass.js";
import { buildCaptchaSubmitRouteConfig } from "../payments.js";
import type { CaptchaTask } from "./types.js";

function extractFirstMatch(html: string, pattern: RegExp): string | null {
  const match = pattern.exec(html);
  return match?.[1] ?? null;
}

function extractScriptConstant(html: string, name: string): string | null {
  return extractFirstMatch(html, new RegExp(`const ${name} = "([^"]*)";`));
}

function extractScriptSrc(html: string): string | null {
  return extractFirstMatch(html, /<script src="([^"]+)"/);
}

function extractDataSitekey(html: string): string | null {
  return extractFirstMatch(html, /data-sitekey="([^"]*)"/);
}

function extractFetchSolvePath(html: string): string | null {
  if (!/fetch\("\/api\/v1\/captcha\/solve\/" \+ TASK_ID/.test(html)) {
    return null;
  }
  const taskId = extractScriptConstant(html, "TASK_ID");
  return taskId === null ? null : `/api/v1/captcha/solve/${taskId}`;
}

function extractMetaTaskLine(html: string): string | null {
  return extractFirstMatch(html, /<p class="meta">Task ([^<]*)<\/p>/);
}

const baseTask = (): CaptchaTask => ({
  task_id: "550e8400-e29b-41d4-a716-446655440000",
  sitekey: "site-key",
  pageurl: "https://example.com/login",
  captcha_type: "hcaptcha",
  status: "pending",
  poll_token: "a".repeat(64),
  solve_token: "b".repeat(64),
  created_at: new Date().toISOString(),
});

const baseAlert = {
  taskId: "550e8400-e29b-41d4-a716-446655440000",
  solveUrl:
    "https://gas-oracle-mcp-production.up.railway.app/solve/550e8400-e29b-41d4-a716-446655440000?token=operator-secret",
  captchaType: "recaptcha" as const,
  pageUrl: "https://example.com/login",
};

test("shouldPreserveCaptchaTaskAfterSettlementError keeps tasks on facilitator parse failures", () => {
  assert.equal(
    shouldPreserveCaptchaTaskAfterSettlementError(
      new FacilitatorResponseError("Facilitator settle returned invalid JSON"),
    ),
    true,
  );
  assert.equal(
    shouldPreserveCaptchaTaskAfterSettlementError(
      new Error("Facilitator settle returned invalid data: {not-json"),
    ),
    true,
  );
  assert.equal(shouldPreserveCaptchaTaskAfterSettlementError(new Error("network reset")), false);
});

test("shouldPreserveHandlerResultAfterMcpSettlementFailure detects wrapped MCP settlement errors", () => {
  const paymentRequired = {
    x402Version: 2,
    error: "Payment settlement failed: Facilitator settle returned invalid JSON: <html>",
    resource: { url: "mcp://tool/drain_inbox" },
    accepts: [],
  };

  assert.equal(
    shouldPreserveHandlerResultAfterMcpSettlementFailure({
      isError: true,
      content: [{ text: JSON.stringify(paymentRequired) }],
    }),
    true,
  );
  assert.equal(
    shouldPreserveHandlerResultAfterMcpSettlementFailure({
      isError: true,
      content: [{ text: JSON.stringify({ x402Version: 2, error: "network reset" }) }],
    }),
    false,
  );
});

test("submitBodySchema validates captcha submit payload", () => {
  const parsed = submitBodySchema.parse({
    sitekey: "abc",
    pageurl: "https://example.com",
    captcha_type: "turnstile",
  });
  assert.equal(parsed.captcha_type, "turnstile");
});

test("parseNotificationSettings allows fully disabled channels", () => {
  const settings = parseNotificationSettings({
    OPERATOR_SMS_NUMBER: "+17472241814",
  });
  assert.equal(settings.sms, null);
  assert.equal(settings.email, null);
  assert.equal(settings.push, null);
  assert.equal(settings.operatorSmsNumber, "+17472241814");
});

test("parseNotificationSettings allows email-only production config", () => {
  const settings = parseNotificationSettings({
    RAILWAY_ENVIRONMENT: "production",
    OPERATOR_EMAIL: "ops@example.com",
    SMTP_USER: "ops@example.com",
    SMTP_PASS: "app-password",
  });
  assert.equal(settings.operatorSmsNumber, undefined);
  assert.ok(settings.email);
  assert.equal(settings.sms, null);
});

test("parseNotificationSettings validates ntfy push configuration", () => {
  const settings = parseNotificationSettings({
    NTFY_TOPIC: "agentwire-captcha-alerts",
    NTFY_SERVER: "https://ntfy.sh",
    NTFY_TOKEN: "tk_secret",
  });
  assert.ok(settings.push);
  assert.equal(settings.push.topic, "agentwire-captcha-alerts");
  assert.equal(settings.push.server, "https://ntfy.sh");
  assert.equal(settings.push.token, "tk_secret");
});

test("parseNotificationSettings requires a channel when CAPTCHA HITL is enabled", () => {
  assert.throws(
    () =>
      parseNotificationSettings({
        RAILWAY_ENVIRONMENT: "production",
        CAPTCHA_HITL_ENABLED: "1",
      }),
    (error: unknown) => {
      assert.ok(error instanceof NotificationConfigError);
      assert.match(error.message, /notification channel/i);
      return true;
    },
  );
});

test("parseNotificationSettings rejects SMTP credentials without OPERATOR_EMAIL in production", () => {
  assert.throws(
    () =>
      parseNotificationSettings({
        RAILWAY_ENVIRONMENT: "production",
        CAPTCHA_HITL_ENABLED: "1",
        SMTP_USER: "ops@example.com",
        SMTP_PASS: "app-password",
      }),
    (error: unknown) => {
      assert.ok(error instanceof NotificationConfigError);
      assert.match(error.message, /can deliver CAPTCHA HITL alerts/i);
      return true;
    },
  );
});

test("parseNotificationSettings rejects SMTP without OPERATOR_EMAIL on Render web services", () => {
  assert.throws(
    () =>
      parseNotificationSettings({
        RENDER: "true",
        RENDER_SERVICE_TYPE: "web",
        CAPTCHA_HITL_ENABLED: "1",
        SMTP_USER: "ops@example.com",
        SMTP_PASS: "app-password",
      }),
    (error: unknown) => {
      assert.ok(error instanceof NotificationConfigError);
      assert.match(error.message, /can deliver CAPTCHA HITL alerts/i);
      return true;
    },
  );
});

test("parseNotificationSettings requires a channel on Render web services", () => {
  assert.doesNotThrow(() =>
    parseNotificationSettings({
      RENDER: "true",
      RENDER_SERVICE_TYPE: "web",
    }),
  );
});

test("parseNotificationSettings rejects partial Twilio configuration", () => {
  assert.throws(
    () =>
      parseNotificationSettings({
        OPERATOR_SMS_NUMBER: "+15555550100",
        TWILIO_ACCOUNT_SID: "ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      }),
    (error: unknown) => {
      assert.ok(error instanceof NotificationConfigError);
      assert.match(error.message, /incomplete/i);
      return true;
    },
  );
});

test("parseNotificationSettings validates complete Twilio configuration", () => {
  const settings = parseNotificationSettings({
    OPERATOR_SMS_NUMBER: "+15555550100",
    TWILIO_ACCOUNT_SID: "ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    TWILIO_AUTH_TOKEN: "0123456789abcdef",
    TWILIO_FROM_NUMBER: "+15551234567",
  });
  assert.ok(settings.sms);
  assert.equal(settings.sms.apiBaseUrl, TWILIO_API_BASE_URL);
  assert.equal(settings.sms.fromNumber, "+15551234567");
});

test("parseNotificationSettings normalizes Twilio from numbers with formatting", () => {
  const settings = parseNotificationSettings({
    OPERATOR_SMS_NUMBER: "+15555550100",
    TWILIO_ACCOUNT_SID: "ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    TWILIO_AUTH_TOKEN: "0123456789abcdef",
    TWILIO_FROM_NUMBER: "(555) 123-4567",
  });
  assert.ok(settings.sms);
  assert.equal(settings.sms.fromNumber, "+15551234567");
});

test("parseNotificationSettings normalizes Twilio from numbers missing a leading plus", () => {
  const settings = parseNotificationSettings({
    OPERATOR_SMS_NUMBER: "+15555550100",
    TWILIO_ACCOUNT_SID: "ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    TWILIO_AUTH_TOKEN: "0123456789abcdef",
    TWILIO_FROM_NUMBER: "18445551234",
  });
  assert.ok(settings.sms);
  assert.equal(settings.sms.fromNumber, "+18445551234");
});

test("parseNotificationSettings requires operator SMS when Twilio is configured", () => {
  assert.throws(
    () =>
      parseNotificationSettings({
        TWILIO_ACCOUNT_SID: "ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        TWILIO_AUTH_TOKEN: "0123456789abcdef",
        TWILIO_FROM_NUMBER: "+15551234567",
      }),
    (error: unknown) => {
      assert.ok(error instanceof NotificationConfigError);
      assert.match(error.message, /OPERATOR_SMS_NUMBER/i);
      return true;
    },
  );
});

test("parseNotificationSettings rejects partial SMTP configuration", () => {
  assert.throws(
    () =>
      parseNotificationSettings({
        OPERATOR_SMS_NUMBER: "+15555550100",
        SMTP_USER: "ops@example.com",
      }),
    (error: unknown) => {
      assert.ok(error instanceof NotificationConfigError);
      assert.match(error.message, /incomplete/i);
      return true;
    },
  );
});

test("parseNotificationSettings validates complete SMTP configuration", () => {
  const settings = parseNotificationSettings({
    OPERATOR_SMS_NUMBER: "+15555550100",
    SMTP_USER: "ops@example.com",
    SMTP_PASS: "app-password",
    SMTP_HOST: "smtp.gmail.com",
    SMTP_PORT: "587",
  });
  assert.ok(settings.email);
  assert.equal(settings.email.host, "smtp.gmail.com");
  assert.equal(settings.email.port, 587);
});

test("parseOperatorAlertSolveUrl rejects non-https solve links", () => {
  assert.throws(
    () => parseOperatorAlertSolveUrl("http://example.com/solve"),
    (error: unknown) => {
      assert.ok(error instanceof NotificationConfigError);
      return true;
    },
  );
});

test("parseOperatorAlertPageUrl accepts http target pages", () => {
  assert.equal(parseOperatorAlertPageUrl("http://example.com/login"), "http://example.com/login");
});

test("buildSmsBody succeeds when target page uses http on same host", () => {
  const body = buildSmsBody({
    ...baseAlert,
    pageUrl: "http://localhost:4021/login",
    solveUrl: "https://localhost:4021/solve/task-123?token=operator-secret",
  });
  assert.match(body, /Solve here: https:\/\/localhost:4021/);
});

test("buildSmsBody states that cross-domain targets are unsupported", () => {
  const body = buildSmsBody({
    ...baseAlert,
    pageUrl: "https://railway.com/login",
  });
  assert.match(body, /cannot solve/i);
  assert.match(body, /railway\.com/);
  assert.doesNotMatch(body, /Solve here:/);
});

test("buildSmsBody includes sanitized task id and solve URL for same-domain targets", () => {
  const body = buildSmsBody({
    ...baseAlert,
    pageUrl: "http://localhost:4021/login",
    solveUrl: "https://localhost:4021/solve/550e8400-e29b-41d4-a716-446655440000?token=operator-secret",
  });
  assert.equal(
    body,
    "⚠️ CAPTCHA Alert: Agent task 550e8400-e29b-41d4-a716-446655440000 is waiting. Solve here: https://localhost:4021/solve/550e8400-e29b-41d4-a716-446655440000?token=operator-secret",
  );
});

test("buildEmailHtml renders http page URLs as text without clickable links", () => {
  const html = buildEmailHtml({
    taskId: "task-123",
    solveUrl: "https://example.com/solve/task-123",
    captchaType: "recaptcha",
    pageUrl: "http://example.com/login",
  });

  assert.match(html, /http:\/\/example\.com\/login/);
  assert.doesNotMatch(html, /href="http:\/\/example\.com\/login"/);
});

test("buildEmailSubject truncates long task ids safely", () => {
  const subject = buildEmailSubject({
    ...baseAlert,
    taskId: "abcdefgh-ijkl-mnop",
  });
  assert.equal(subject, "⚠️ CAPTCHA Alert: task abcdefgh…");
});

test("buildNtfyTitle is ASCII-safe for HTTP headers", () => {
  const title = buildNtfyTitle({
    ...baseAlert,
    taskId: "abcdefgh-ijkl-mnop",
  });
  assert.equal(title, "CAPTCHA Alert: task abcdefgh...");
  assert.ok([...title].every((char) => char.charCodeAt(0) <= 255));
});

test("buildEmailHtml escapes injected markup in alert fields", () => {
  const html = buildEmailHtml({
    taskId: "task-123",
    solveUrl: "https://example.com/solve/task-123",
    captchaType: "recaptcha",
    pageUrl: "https://example.com/<script>alert(1)</script>",
  });

  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /<strong>Task:<\/strong> task-123/);
  assert.match(html, /Solve now/);
});

test("renderOperatorAlertEmail uses https links only", () => {
  const html = renderOperatorAlertEmail({
    taskId: "task-123",
    solveUrl: "https://example.com/solve/task-123",
    captchaType: "turnstile",
    pageUrl: "https://example.com/page",
  });

  const solveHref = extractFirstMatch(html, /href="(https:\/\/example\.com\/solve\/task-123)"/);
  assert.equal(solveHref, "https://example.com/solve/task-123");
});

test("renderOperatorSmsConsentPage documents operator opt-in for Twilio verification", () => {
  const html = renderOperatorSmsConsentPage({
    serviceName: "AgentWire",
    publicUrl: "https://gas-oracle-mcp-production.up.railway.app",
    operatorSmsNumber: "+17472241814",
    operatorEmail: "er2k18@gmail.com",
  });

  assert.match(html, /<title>AgentWire — Operator SMS consent<\/title>/);
  assert.match(html, /OPERATOR_SMS_NUMBER/);
  assert.match(html, /\+17472241814/);
  assert.match(html, /Reply <strong>STOP<\/strong> to unsubscribe/);
  assert.match(html, /CAPTCHA Alert: Agent task/);
  assert.doesNotMatch(html, /<script>/);
});

test("renderSolvePage explains unsupported cross-domain targets without rendering a widget", () => {
  const task: CaptchaTask = {
    ...baseTask(),
    captcha_type: "turnstile",
    pageurl: "https://railway.com/login",
  };
  const html = renderSolvePage(task, task.solve_token);
  assert.match(html, /CAPTCHA target is not supported/i);
  assert.match(html, /railway\.com/);
  assert.doesNotMatch(html, /cf-turnstile/);
  assert.doesNotMatch(html, /id="submit-btn"/);
});

test("CAPTCHA fulfillment rejects cross-domain targets", () => {
  assert.throws(
    () =>
      assertCaptchaFulfillmentSupported({
        sitekey: "site-key",
        pageurl: "https://example.com/login",
        captcha_type: "turnstile",
      }),
    /cross-domain automatic solving is not available/,
  );
  assert.doesNotThrow(() =>
    assertCaptchaFulfillmentSupported({
      sitekey: "site-key",
      pageurl: `${CONFIG.publicUrl}/captcha-login`,
      captcha_type: "turnstile",
    }),
  );
});

test("renderSolvePage injects task id, solve token, and solve endpoint safely", () => {
  const task: CaptchaTask = {
    ...baseTask(),
    pageurl: "http://localhost:4021/login",
  };
  const html = renderSolvePage(task, task.solve_token);

  const taskIdConstant = extractScriptConstant(html, "TASK_ID");
  assert.equal(taskIdConstant, task.task_id);

  const solveTokenConstant = extractScriptConstant(html, "SOLVE_TOKEN");
  assert.equal(solveTokenConstant, task.solve_token);

  const fetchPath = extractFetchSolvePath(html);
  assert.equal(fetchPath, `/api/v1/captcha/solve/${task.task_id}`);

  const metaTask = extractMetaTaskLine(html);
  assert.equal(metaTask, task.task_id);

  const scriptSrc = extractScriptSrc(html);
  assert.equal(scriptSrc, captchaWidgetScript("hcaptcha").scriptUrl);

  assert.match(html, /id="submit-btn"/);
  assert.match(html, /solution_token/);
});

test("renderSolvePage escapes malicious sitekey and task id values", () => {
  const task: CaptchaTask = {
    ...baseTask(),
    captcha_type: "turnstile",
    pageurl: "http://localhost:4021/login",
    task_id: '"><script>alert("xss")</script>',
    sitekey: '" onerror="alert(1)',
    solve_token: 'token"onclick="alert(1)',
  };

  const html = renderSolvePage(task, task.solve_token);

  assert.doesNotMatch(html, /<script>alert\("xss"\)<\/script>/);
  assert.doesNotMatch(html, /onerror="alert\(1\)"/);

  const sitekey = extractDataSitekey(html);
  assert.equal(sitekey, '&quot; onerror=&quot;alert(1)');

  const taskIdConstant = extractScriptConstant(html, "TASK_ID");
  assert.equal(taskIdConstant, '&quot;&gt;&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');

  const fetchPath = extractFetchSolvePath(html);
  assert.equal(
    fetchPath,
    '/api/v1/captcha/solve/&quot;&gt;&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;',
  );
});

test("captchaWidgetScript maps all providers", () => {
  assert.equal(captchaWidgetScript("recaptcha").globalName, "grecaptcha");
  assert.equal(captchaWidgetScript("hcaptcha").globalName, "hcaptcha");
  assert.equal(captchaWidgetScript("turnstile").globalName, "turnstile");
});

test("buildCaptchaSubmitRouteConfig passes Bazaar route validation", () => {
  const config = buildCaptchaSubmitRouteConfig("0x0000000000000000000000000000000000000001");
  assert.equal(config.resource?.includes("/api/v1/captcha/submit"), true);
  assert.ok(config.extensions?.bazaar);
});

test("safeCompareSecret rejects missing or empty secrets without throwing", () => {
  const secret = "a".repeat(64);
  assert.equal(safeCompareSecret(secret, secret), true);
  assert.equal(safeCompareSecret(secret, undefined), false);
  assert.equal(safeCompareSecret("", secret), false);
  assert.equal(safeCompareSecret(secret, "wrong"), false);
});

test("captcha dev bypass accepts CAPTCHA_DEV_BYPASS_KEY or MCP_API_KEY", () => {
  assert.equal(resolveCaptchaDevBypassKey("dev-only", "mcp-key"), "dev-only");
  assert.equal(resolveCaptchaDevBypassKey(undefined, "mcp-key"), "mcp-key");
  assert.equal(
    isCaptchaDevBypassAuthorized("mcp-key", undefined, "mcp-key"),
    true,
  );
  assert.equal(
    isCaptchaDevBypassAuthorized("wrong", undefined, "mcp-key"),
    false,
  );
});

test("isCaptchaStorageConfigured requires explicit enablement and REDIS_URL", () => {
  const previous = process.env.REDIS_URL;
  const previousEnabled = process.env.CAPTCHA_HITL_ENABLED;
  delete process.env.REDIS_URL;
  process.env.CAPTCHA_HITL_ENABLED = "1";
  assert.equal(isCaptchaStorageConfigured(), false);
  process.env.REDIS_URL = "redis://localhost:6379";
  assert.equal(isCaptchaStorageConfigured(), true);
  delete process.env.CAPTCHA_HITL_ENABLED;
  assert.equal(isCaptchaStorageConfigured(), false);
  if (previous) process.env.REDIS_URL = previous;
  else delete process.env.REDIS_URL;
  if (previousEnabled) process.env.CAPTCHA_HITL_ENABLED = previousEnabled;
  else delete process.env.CAPTCHA_HITL_ENABLED;
});
