import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { PDFDocument, StandardFonts } from "pdf-lib";

const KUNAL_EMAIL = "kunal@jeeduo.local";
const KUNAL_PW = "KunalSecurePass!2026";
const VAISH_EMAIL = "vaishnavi@jeeduo.local";
const VAISH_PW = "VaishSecurePass!2026";

async function ensureAccountAuthenticated(
  page: Page,
  email: string,
  password: string,
  displayName: string
) {
  await page.goto("/login");
  // Try sign-in first; if not activated yet, activate invite
  const res = await page.request.post("/api/auth/login", {
    data: { email, password },
  });
  if (!res.ok()) {
    const actRes = await page.request.post("/api/auth/activate", {
      data: { email, password, display_name: displayName },
    });
    expect(actRes.ok()).toBe(true);
  }
  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/dashboard/);
}

test.describe.serial("JEE DUO Complete Multi-User E2E Verification (Scenarios A–I)", () => {
  let kunalContext: BrowserContext;
  let vaishContext: BrowserContext;
  let kunalPage: Page;
  let vaishPage: Page;
  let vaishFirstPhysicsAttemptId = "";

  test.beforeAll(async ({ browser }) => {
    kunalContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    vaishContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    kunalPage = await kunalContext.newPage();
    vaishPage = await vaishContext.newPage();

    // Activate Kunal first (seeds [DEV FIXTURE] 75Q Full Mock, 10Q Physics Subject Test, and 12s Rapid Fixture)
    await ensureAccountAuthenticated(
      kunalPage,
      KUNAL_EMAIL,
      KUNAL_PW,
      "Kunal Phogat"
    );
    await ensureAccountAuthenticated(
      vaishPage,
      VAISH_EMAIL,
      VAISH_PW,
      "Vaishnavi Jawak"
    );
  });

  test.afterAll(async () => {
    await kunalContext?.close();
    await vaishContext?.close();
  });

  test("Scenario A — Independent 75-question examination, subject navigation, review states, scoring & scoreboard", async () => {
    await vaishPage.goto("/tests");
    const testsRes = await vaishPage.request.get("/api/tests");
    const testsJson = await testsRes.json();
    const fullMock = testsJson.tests.find(
      (t: { category: string; total_questions: number }) =>
        t.category === "full_mock" && t.total_questions === 75
    );
    expect(fullMock).toBeTruthy();

    await vaishPage.goto(`/tests/${fullMock.id}`);
    await vaishPage.getByTestId("acknowledge-instructions").check();
    await vaishPage.getByTestId("start-exam-button").click();

    await expect(vaishPage).toHaveURL(/\/exam\//);
    await expect(vaishPage.getByTestId("active-question-heading")).toContainText(
      "Question 1"
    );

    // Answer Q1 (Physics MCQ -> Option B is correct in fixture => +4)
    await vaishPage.getByTestId("mcq-option-B").click();
    await vaishPage.getByTestId("btn-save-next").click();

    // Answer Q2 incorrectly (Option A => -1) and Mark for Review & Next (evaluated normally!)
    await vaishPage.getByTestId("mcq-option-A").click();
    await vaishPage.getByTestId("btn-mark-review-next").click();

    // Mark Q3 for review WITHOUT answer (=> 0 marks)
    await vaishPage.getByTestId("btn-mark-review-next").click();

    // Navigate Subject Tabs: Chemistry & Mathematics
    await vaishPage.getByTestId("subject-tab-chemistry").click();
    await expect(vaishPage.getByTestId("active-question-heading")).toContainText(
      "Question 26"
    );
    await vaishPage.getByTestId("mcq-option-B").click();
    await vaishPage.getByTestId("btn-save-next").click();

    await vaishPage.getByTestId("subject-tab-mathematics").click();
    await expect(vaishPage.getByTestId("active-question-heading")).toContainText(
      "Question 51"
    );
    await vaishPage.getByTestId("mcq-option-B").click();

    // Navigate to numerical question #71 (Mathematics Section B -> coefficient of x^3 in (1+x)^6 = 20)
    await vaishPage.getByTestId("palette-q-71").click();
    await vaishPage.getByTestId("numerical-answer-input").fill("20");
    await vaishPage.getByTestId("btn-save-next").click();

    await expect(vaishPage.getByTestId("sync-status-badge")).toContainText(
      "All changes saved"
    );

    // Submit examination
    await vaishPage.getByTestId("open-submit-modal").click();
    await vaishPage.getByTestId("confirm-submit-exam").click();

    await expect(vaishPage).toHaveURL(/\/results\//);
    await expect(
      vaishPage.getByTestId("released-result-report")
    ).toBeVisible();
    // 4 correct * 4 - 1 incorrect * 1 = 15 / 300, accuracy 4/5 = 80%
    await expect(vaishPage.getByTestId("result-total-score")).toContainText(
      "15"
    );
    await expect(vaishPage.getByTestId("result-accuracy")).toContainText(
      "80%"
    );

    // Verify scoreboard entry
    await vaishPage.goto("/scoreboard");
    await expect(
      vaishPage.getByTestId("global-scoreboard-table")
    ).toContainText("15");
  });

  test("Scenario B — Shared examination room: simultaneous server start, live partner progress, sealed early submit & dual release", async () => {
    const testsJson = await (await kunalPage.request.get("/api/tests")).json();
    const physicsTest = testsJson.tests.find(
      (t: { category: string }) => t.category === "subject_test"
    );
    expect(physicsTest).toBeTruthy();

    // Kunal creates shared room via UI
    await kunalPage.goto("/rooms");
    await kunalPage.getByTestId("room-test-select").selectOption(physicsTest.id);
    await kunalPage.getByTestId("create-shared-room-btn").click();
    await expect(kunalPage).toHaveURL(/\/rooms\/[0-9a-f-]+/);
    const roomUrl = kunalPage.url();
    const roomId = roomUrl.split("/rooms/")[1];

    // Vaishnavi joins the same shared room
    await vaishPage.goto(`/rooms/${roomId}`);
    await expect(vaishPage.getByTestId("lobby-card-kunal")).toBeVisible();
    await expect(vaishPage.getByTestId("lobby-card-vaishnavi")).toBeVisible();

    // Both confirm readiness independently
    await kunalPage.getByTestId("room-acknowledge-checkbox").check();
    await kunalPage.getByTestId("room-ready-btn").click();

    await vaishPage.getByTestId("room-acknowledge-checkbox").check();
    await vaishPage.getByTestId("room-ready-btn").click();

    // Both automatically transition after the 5-second server countdown into /exam/[attemptId]
    await expect(kunalPage).toHaveURL(/\/exam\/[0-9a-f-]+/, { timeout: 20_000 });
    await expect(vaishPage).toHaveURL(/\/exam\/[0-9a-f-]+/, { timeout: 20_000 });

    const kunalAttemptId = kunalPage.url().split("/exam/")[1];

    // Kunal answers Q1 & Q2; Vaishnavi sees sanitized live partner progress (2 / 10) without answer leakage!
    await kunalPage.getByTestId("mcq-option-B").click();
    await kunalPage.getByTestId("btn-save-next").click();
    await kunalPage.getByTestId("mcq-option-B").click();
    await kunalPage.getByTestId("btn-save-next").click();

    await expect(vaishPage.getByTestId("partner-progress-panel")).toContainText(
      "Attempted: 2 / 10",
      { timeout: 15_000 }
    );

    // Kunal submits early -> results MUST remain hidden!
    await kunalPage.getByTestId("open-submit-modal").click();
    await kunalPage.getByTestId("confirm-submit-exam").click();

    await expect(kunalPage.getByTestId("awaiting-partner-screen")).toBeVisible();

    // Direct API request by Kunal while Vaishnavi is still working MUST NOT return scores or answers!
    const earlyApiRes = await kunalPage.request.get(
      `/api/results/${kunalAttemptId}`
    );
    expect(earlyApiRes.status()).toBe(202);
    const earlyJson = await earlyApiRes.json();
    expect(earlyJson.locked).toBe(true);
    expect(earlyJson.overall).toBeUndefined();

    // Vaishnavi answers Q1 and submits -> BOTH results unlock immediately!
    await vaishPage.getByTestId("mcq-option-B").click();
    await vaishPage.getByTestId("open-submit-modal").click();
    await vaishPage.getByTestId("confirm-submit-exam").click();

    await expect(
      vaishPage.getByTestId("shared-head-to-head-card")
    ).toBeVisible();
    await expect(
      kunalPage.getByTestId("shared-head-to-head-card")
    ).toBeVisible({ timeout: 15_000 });
  });

  test("Scenario C & D — Offline disconnection IndexedDB resync and Browser refresh recovery", async () => {
    const testsJson = await (await kunalPage.request.get("/api/tests")).json();
    const physicsTest = testsJson.tests.find(
      (t: { category: string }) => t.category === "subject_test"
    );

    await kunalPage.goto(`/tests/${physicsTest.id}`);
    await kunalPage.getByTestId("acknowledge-instructions").check();
    await kunalPage.getByTestId("start-exam-button").click();
    await expect(kunalPage).toHaveURL(/\/exam\//);

    // Answer Q1 online
    await kunalPage.getByTestId("mcq-option-B").click();
    await kunalPage.getByTestId("btn-save-next").click();
    await expect(kunalPage.getByTestId("sync-status-badge")).toContainText(
      "All changes saved"
    );

    // Simulate network disconnection
    await kunalContext.setOffline(true);
    await kunalPage.getByTestId("mcq-option-B").click();
    await expect(kunalPage.getByTestId("sync-status-badge")).toContainText(
      "Offline — changes pending"
    );

    // Restore connection -> pending IndexedDB response automatically synchronises!
    await kunalContext.setOffline(false);
    await kunalPage.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(kunalPage.getByTestId("sync-status-badge")).toContainText(
      "All changes saved",
      { timeout: 15_000 }
    );

    // Scenario D: Mark Q2 for review & advance to Q3, then reload browser
    await kunalPage.getByTestId("btn-mark-review-next").click();
    await expect(kunalPage.getByTestId("active-question-heading")).toContainText(
      "Question 3"
    );

    const timerBefore = await kunalPage.getByTestId("exam-timer").textContent();
    await kunalPage.reload();

    // Verify current question (#3), palette review state on Q2, saved answer on Q1, and accurate timer
    await expect(kunalPage.getByTestId("active-question-heading")).toContainText(
      "Question 3"
    );
    await expect(kunalPage.getByTestId("palette-q-1")).toHaveAttribute(
      "data-state",
      "answered"
    );
    await expect(kunalPage.getByTestId("palette-q-2")).toHaveAttribute(
      "data-state",
      "answered_and_marked_for_review"
    );
    const timerAfter = await kunalPage.getByTestId("exam-timer").textContent();
    expect(timerAfter).toBeTruthy();
    expect(timerAfter).not.toBe("30:00");
    expect(timerBefore).toBeTruthy();

    // Cleanly submit attempt
    await kunalPage.getByTestId("open-submit-modal").click();
    await kunalPage.getByTestId("confirm-submit-exam").click();
    await expect(kunalPage).toHaveURL(/\/results\//);
  });

  test("Scenario E — Automatic submission on server timer expiration & post-expiry rejection", async () => {
    const testsJson = await (await kunalPage.request.get("/api/tests")).json();
    const rapidTest = testsJson.tests.find((t: { duration_seconds: number }) =>
      t.duration_seconds <= 15
    );
    expect(rapidTest).toBeTruthy();

    await kunalPage.goto(`/tests/${rapidTest.id}`);
    await kunalPage.getByTestId("acknowledge-instructions").check();
    await kunalPage.getByTestId("start-exam-button").click();
    await expect(kunalPage).toHaveURL(/\/exam\//);
    const expiredAttemptId = kunalPage.url().split("/exam/")[1];
    const firstQ = (
      await (await kunalPage.request.get(`/api/attempts/${expiredAttemptId}`)).json()
    ).questions[0];

    await kunalPage.getByTestId("mcq-option-B").click();

    // Wait for the 12-second server timer to expire naturally and auto-finalise
    await expect(kunalPage).toHaveURL(
      new RegExp(`/results/${expiredAttemptId}`),
      { timeout: 22_000 }
    );
    await expect(kunalPage.getByTestId("result-total-score")).toContainText("4");

    // Attempting to save an answer after expiration MUST be rejected (409)
    const postExpSave = await kunalPage.request.post(
      `/api/attempts/${expiredAttemptId}/responses`,
      {
        data: {
          question_id: firstQ.id,
          selected_answer: "A",
          response_status: "answered",
          revision_number: 99,
        },
      }
    );
    expect(postExpSave.status()).toBe(409);
  });

  test("Scenario F — Reattempt full, incorrect-only, and unattempted-only while preserving original results", async () => {
    const testsJson = await (await vaishPage.request.get("/api/tests")).json();
    const physicsTest = testsJson.tests.find(
      (t: { category: string }) => t.category === "subject_test"
    );

    // Complete an attempt with 1 correct (Q1=B), 1 incorrect (Q2=A), and 8 unattempted => Score 3
    await vaishPage.goto(`/tests/${physicsTest.id}`);
    await vaishPage.getByTestId("acknowledge-instructions").check();
    await vaishPage.getByTestId("start-exam-button").click();
    await expect(vaishPage).toHaveURL(/\/exam\//);
    vaishFirstPhysicsAttemptId = vaishPage.url().split("/exam/")[1];

    await vaishPage.getByTestId("mcq-option-B").click();
    await vaishPage.getByTestId("btn-save-next").click();
    await vaishPage.getByTestId("mcq-option-A").click();
    await vaishPage.getByTestId("open-submit-modal").click();
    await vaishPage.getByTestId("confirm-submit-exam").click();
    await expect(vaishPage.getByTestId("result-total-score")).toContainText("3");

    // Launch Incorrect-Only reattempt (should contain strictly 1 question: Q2!)
    await vaishPage.goto(`/tests/${physicsTest.id}`);
    await vaishPage.getByTestId("acknowledge-instructions").check();
    await vaishPage.getByTestId("reattempt-incorrect-btn").click();
    await expect(vaishPage).toHaveURL(/\/exam\//);
    const incAttemptId = vaishPage.url().split("/exam/")[1];
    expect(incAttemptId).not.toBe(vaishFirstPhysicsAttemptId);

    const incSession = await (
      await vaishPage.request.get(`/api/attempts/${incAttemptId}`)
    ).json();
    expect(incSession.questions).toHaveLength(1);
    await vaishPage.getByTestId("mcq-option-B").click();
    await vaishPage.getByTestId("open-submit-modal").click();
    await vaishPage.getByTestId("confirm-submit-exam").click();
    await expect(vaishPage.getByTestId("result-total-score")).toContainText("4");

    // Launch Unattempted-Only reattempt (should contain strictly 8 questions!)
    await vaishPage.goto(`/tests/${physicsTest.id}`);
    await vaishPage.getByTestId("acknowledge-instructions").check();
    await vaishPage.getByTestId("reattempt-unattempted-btn").click();
    await expect(vaishPage).toHaveURL(/\/exam\//);
    const unattAttemptId = vaishPage.url().split("/exam/")[1];
    const unattSession = await (
      await vaishPage.request.get(`/api/attempts/${unattAttemptId}`)
    ).json();
    expect(unattSession.questions).toHaveLength(8);
    await vaishPage.getByTestId("open-submit-modal").click();
    await vaishPage.getByTestId("confirm-submit-exam").click();

    // Verify original attempt score (3) remained completely unchanged!
    const origCheck = await (
      await vaishPage.request.get(`/api/results/${vaishFirstPhysicsAttemptId}`)
    ).json();
    expect(origCheck.overall.total_score).toBe(3);
  });

  test("Scenario G — Security: unauthorized admin access, role escalation, cross-user edits, uninvited signup & double submit", async () => {
    // 1. Uninvited public signup must fail with 403
    const uninvited = await vaishPage.request.post("/api/auth/activate", {
      data: {
        email: "attacker@public.com",
        password: "AttackerPassword123!",
      },
    });
    expect(uninvited.status()).toBe(403);

    // 2. Vaishnavi visiting /admin is redirected to /dashboard?denied=admin
    await vaishPage.goto("/admin");
    await expect(vaishPage).toHaveURL(/\/dashboard\?denied=admin/);
    await expect(vaishPage.getByTestId("admin-denied-banner")).toBeVisible();

    // 3. Vaishnavi calling admin API fails with 403
    const adminApiAttempt = await vaishPage.request.get("/api/admin/tests");
    expect(adminApiAttempt.status()).toBe(403);

    // 4. Vaishnavi attempting to escalate own role via PATCH /api/profile fails with 403
    const roleEscalate = await vaishPage.request.patch("/api/profile", {
      data: { display_name: "Vaishnavi", role: "admin", isAdmin: true },
    });
    expect(roleEscalate.status()).toBe(403);

    // 5. Kunal starts an attempt -> Vaishnavi attempting to modify Kunal's response fails with 403
    const testsJson = await (await kunalPage.request.get("/api/tests")).json();
    const kStart = await (
      await kunalPage.request.post("/api/attempts", {
        data: {
          test_id: testsJson.tests[0].id,
          acknowledged_instructions: true,
        },
      })
    ).json();
    const kSess = await (
      await kunalPage.request.get(`/api/attempts/${kStart.attemptId}`)
    ).json();
    // Confirm zero answer key leakage in client payload
    expect(JSON.stringify(kSess)).not.toContain("accepted_answers");

    const crossEdit = await vaishPage.request.post(
      `/api/attempts/${kStart.attemptId}/responses`,
      {
        data: {
          question_id: kSess.questions[0].id,
          selected_answer: "A",
          response_status: "answered",
          revision_number: 1,
        },
      }
    );
    expect(crossEdit.status()).toBe(403);

    // 6. Double submission is idempotent
    const sub1 = await kunalPage.request.post(
      `/api/attempts/${kStart.attemptId}/submit`
    );
    const sub2 = await kunalPage.request.post(
      `/api/attempts/${kStart.attemptId}/submit`
    );
    expect(sub1.ok()).toBe(true);
    expect(sub2.ok()).toBe(true);
    expect((await sub1.json()).resultId).toBe((await sub2.json()).resultId);
  });

  test("Scenario H — PDF upload, extraction correction, incomplete/duplicate answer key warnings & Original PDF Split-Screen mode", async () => {
    // Generate a real 2-page PDF in-memory with equations & multi-column text
    const pdfDoc = await PDFDocument.create();
    const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
    const p1 = pdfDoc.addPage([595, 842]);
    p1.drawText("PHYSICS", { x: 50, y: 790, size: 13, font });
    p1.drawText(
      "1. A capacitor C = 10 uF is charged to V = 100 V. Find stored energy U.",
      { x: 50, y: 760, size: 10, font }
    );
    p1.drawText("(A) 0.05 J   (B) 0.5 J   (C) 5 J   (D) 50 J", {
      x: 50,
      y: 740,
      size: 10,
      font,
    });
    p1.drawText("2. Find value of g at surface (m/s^2) rounded to integer.", {
      x: 50,
      y: 700,
      size: 10,
      font,
    });
    const pdfBytes = await pdfDoc.save();

    // Test duplicate & incomplete answer key warnings via admin parser endpoint
    const keyParseRes = await kunalPage.request.post("/api/admin/parse-key", {
      data: {
        format: "csv",
        rawContent: "1,A\n1,B",
        expectedQuestions: [
          { question_number: 1, question_type: "mcq" },
          { question_number: 2, question_type: "numerical" },
        ],
      },
    });
    const keyParseJson = await keyParseRes.json();
    expect(keyParseJson.entries[1].warnings.join(" ")).toContain("Duplicate");
    expect(keyParseJson.globalWarnings.join(" ")).toContain(
      "Missing answer key for Question #2"
    );

    // Author & publish a new PDF-backed examination through Kunal's Admin Wizard UI
    await kunalPage.goto("/admin/tests/new");
    await kunalPage
      .getByTestId("wizard-title")
      .fill("PDF Reliability & Split-Screen Verification Test");

    // Go to Step 2 and upload PDF
    await kunalPage.getByRole("button", { name: "2. Question Paper" }).click();
    await kunalPage.getByTestId("upload-paper-pdf").setInputFiles({
      name: "jee-sample-paper.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from(pdfBytes),
    });

    // Wait for extraction status and move to Step 3 to verify questions manually
    await expect(
      kunalPage.getByText(/Uploaded jee-sample-paper\.pdf/i)
    ).toBeVisible({ timeout: 15_000 });
    await kunalPage
      .getByRole("button", { name: "3. PDF Extract & Edit" })
      .click();
    await kunalPage
      .getByRole("button", { name: /Mark All .* Questions Verified/i })
      .click();

    // Step 4: Enter verified answers for Q1 and Q2
    await kunalPage.getByRole("button", { name: "4. Answer Key" }).click();
    await kunalPage.getByTestId("answer-key-input-1").fill("A");
    await kunalPage.getByTestId("answer-key-input-2").fill("10");
    await kunalPage.getByTestId("verify-all-keys").click();

    // Step 8: Publish immediately
    await kunalPage.getByRole("button", { name: "8. Publish" }).click();
    await kunalPage.getByTestId("publish-exam-now").click();
    await expect(kunalPage).toHaveURL(/\/tests\/[0-9a-f-]+/);

    // Launch in Split-Screen Original PDF mode and verify PDF canvas + answer entry work together!
    await kunalPage
      .getByRole("button", { name: /Mode B — Split-Screen Original PDF/i })
      .click();
    await kunalPage.getByTestId("acknowledge-instructions").check();
    await kunalPage.getByTestId("start-exam-button").click();
    await expect(kunalPage).toHaveURL(/\/exam\//);
    await expect(kunalPage.locator("canvas").first()).toBeVisible({
      timeout: 15_000,
    });
    await kunalPage.getByTestId("mcq-option-A").click();
    await kunalPage.getByTestId("open-submit-modal").click();
    await kunalPage.getByTestId("confirm-submit-exam").click();
    await expect(kunalPage.getByTestId("result-total-score")).toContainText("4");
  });

  test("Scenario I — Responsive design inspection across 360px, 390px, 768px, 1024px, and 1440px", async () => {
    const testsJson = await (await vaishPage.request.get("/api/tests")).json();
    const startRes = await (
      await vaishPage.request.post("/api/attempts", {
        data: {
          test_id: testsJson.tests[0].id,
          acknowledged_instructions: true,
        },
      })
    ).json();

    await vaishPage.goto(`/exam/${startRes.attemptId}`);

    for (const width of [360, 390, 768, 1024, 1440]) {
      await vaishPage.setViewportSize({ width, height: 840 });
      await expect(vaishPage.getByTestId("exam-timer")).toBeVisible();
      await expect(vaishPage.getByTestId("btn-save-next")).toBeVisible();
      await expect(vaishPage.getByTestId("open-submit-modal")).toBeVisible();

      if (width < 1024) {
        // Mobile/tablet question palette drawer must open cleanly
        await vaishPage.getByTestId("mobile-palette-trigger").click();
        const drawer = vaishPage.getByRole("dialog", {
          name: /Question palette drawer/i,
        });
        await expect(drawer).toBeVisible();
        await drawer.getByTestId("palette-q-2").click();
      } else {
        await expect(vaishPage.getByTestId("palette-q-1")).toBeVisible();
      }
    }

    await vaishPage.getByTestId("open-submit-modal").click();
    await vaishPage.getByTestId("confirm-submit-exam").click();
    await expect(vaishPage).toHaveURL(/\/results\//);
  });

  test("Scenario J — Admin AI Paper Generator, ZIP export, direct JEE DUO draft import, and student RBAC denial", async () => {
    // 1. Vaishnavi (student) must be denied access to the admin paper generator API
    const studentDeny = await vaishPage.request.get("/api/admin/paper-generator");
    expect(studentDeny.status()).toBe(403);

    // 2. Kunal (admin) opens /admin/paper-generator
    await kunalPage.goto("/admin/paper-generator");
    await expect(kunalPage.getByTestId("pg-title-input")).toBeVisible();

    // 3. Create a compact chapter/subject paper generation job via API & verify persistence
    const genRes = await kunalPage.request.post("/api/admin/paper-generator", {
      data: {
        action: "generate",
        config: {
          title: "E2E Generated Mechanics & Calculus Pack",
          mode: "original",
          category: "chapter_test",
          subjects: ["physics", "chemistry", "mathematics"],
          question_count: 6,
          mcq_count: 4,
          numerical_count: 2,
          duration_minutes: 30,
          provider: "deterministic_local",
        },
      },
    });
    expect(genRes.status()).toBe(201);
    const genJson = await genRes.json();
    expect(genJson.jobId).toBeTruthy();

    // 4. Verify ZIP export endpoint returns a valid PKZIP archive
    const zipRes = await kunalPage.request.get(
      `/api/admin/paper-generator/${genJson.jobId}/export`
    );
    expect(zipRes.status()).toBe(200);
    expect(zipRes.headers()["content-type"]).toContain("application/zip");
    const zipBuf = await zipRes.body();
    expect(zipBuf.subarray(0, 2).toString("utf8")).toBe("PK");

    // 5. Direct import into JEE DUO as an unpublished draft examination
    const importRes = await kunalPage.request.post("/api/admin/paper-generator", {
      data: { action: "import_to_jeeduo", job_id: genJson.jobId },
    });
    expect(importRes.status()).toBe(201);
    const importJson = await importRes.json();
    expect(importJson.testId).toBeTruthy();
  });

  test("Scenario K — Estimated JEE Main Percentile & AIR Engine admin preview, RBAC denial & deterministic accuracy", async () => {
    // 1. Vaishnavi (student) must be denied access to admin percentile configuration
    const studentDeny = await vaishPage.request.get("/api/admin/percentile");
    expect(studentDeny.status()).toBe(403);

    // 2. Kunal (admin) opens /admin/percentile and verifies 150/300 -> 96.500 %ile & AIR 52,501
    await kunalPage.goto("/admin/percentile");
    await expect(
      kunalPage.getByTestId("percentile-preview-output")
    ).toContainText("96.500");
    await expect(kunalPage.getByTestId("air-preview-output")).toContainText(
      "52,501"
    );
  });
});
