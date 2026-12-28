import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { withServiceTransaction, type SqlClient } from "@/lib/db/postgres";
import { uploadPrivateObject } from "@/lib/storage/private-storage";
import { shouldSeedDevFixtures } from "@/lib/env";
import { DEFAULT_JEE_MARKING_POLICY } from "@/lib/types";

interface GeneratedFixtureQuestion {
  question_number: number;
  subject_code: "physics" | "chemistry" | "mathematics";
  chapter_name: string;
  section: "A" | "B";
  question_type: "mcq" | "numerical";
  difficulty: "easy" | "moderate" | "hard";
  question_text: string;
  options?: Array<{ label: "A" | "B" | "C" | "D"; text: string }>;
  accepted_answers: string[];
  solution_text: string;
  pdf_page: number;
}

function build75QuestionMockSet(): GeneratedFixtureQuestion[] {
  const items: GeneratedFixtureQuestion[] = [];

  const physicsTemplates = [
    {
      chapter: "Kinematics",
      q: "A projectile is launched from horizontal ground with initial speed $u = 20\\text{ m/s}$ at angle $\\theta = 30^\\circ$. Taking $g = 10\\text{ m/s}^2$, find its horizontal range $R$.",
      opts: ["$10\\sqrt{3}\\text{ m}$", "$20\\sqrt{3}\\text{ m}$", "$40\\text{ m}$", "$15\\sqrt{3}\\text{ m}$"],
      ans: "B",
      sol: "Horizontal range $R = \\frac{u^2 \\sin 2\\theta}{g} = \\frac{400 \\times \\sin 60^\\circ}{10} = 40 \\times \\frac{\\sqrt{3}}{2} = 20\\sqrt{3}\\text{ m}$.",
    },
    {
      chapter: "Laws of Motion",
      q: "A block of mass $4\\text{ kg}$ rests on a rough horizontal surface with $\\mu_s = 0.5$. If a horizontal force of $12\\text{ N}$ is applied ($g = 10\\text{ m/s}^2$), the static friction force acting on the block is:",
      opts: ["$20\\text{ N}$", "$12\\text{ N}$", "$8\\text{ N}$", "$0\\text{ N}$"],
      ans: "B",
      sol: "Maximum static friction $f_{\\max} = \\mu_s m g = 0.5 \\times 4 \\times 10 = 20\\text{ N}$. Since applied force $12\\text{ N} < f_{\\max}$, static friction self-adjusts to $12\\text{ N}$.",
    },
    {
      chapter: "Work, Energy and Power",
      q: "A particle moves along the $x$-axis under force $F(x) = (3x^2 - 2x)\\text{ N}$. The work done as it moves from $x = 0$ to $x = 2\\text{ m}$ is:",
      opts: ["$4\\text{ J}$", "$8\\text{ J}$", "$6\\text{ J}$", "$2\\text{ J}$"],
      ans: "A",
      sol: "$W = \\int_0^2 (3x^2 - 2x)\\,dx = [x^3 - x^2]_0^2 = 8 - 4 = 4\\text{ J}$.",
    },
    {
      chapter: "Electrostatics",
      q: "Two point charges $+q$ and $+4q$ are separated by distance $3a$. The distance from $+q$ along the line joining them where net electric field vanishes is:",
      opts: ["$a/2$", "$a$", "$3a/2$", "$2a$"],
      ans: "B",
      sol: "At distance $x$ from $+q$: $\\frac{q}{x^2} = \\frac{4q}{(3a - x)^2} \\implies 3a - x = 2x \\implies x = a$.",
    },
    {
      chapter: "Current Electricity",
      q: "Three resistors of $6\\,\\Omega$, $6\\,\\Omega$ and $3\\,\\Omega$ are connected in parallel across a $12\\text{ V}$ ideal battery. Total current drawn from the battery is:",
      opts: ["$4\\text{ A}$", "$8\\text{ A}$", "$6\\text{ A}$", "$2\\text{ A}$"],
      ans: "B",
      sol: "$\\frac{1}{R_{\\text{eq}}} = \\frac{1}{6} + \\frac{1}{6} + \\frac{1}{3} = \\frac{2}{3}\\,\\Omega^{-1} \\implies R_{\\text{eq}} = 1.5\\,\\Omega$. Current $I = 12 / 1.5 = 8\\text{ A}$.",
    },
  ];

  const chemistryTemplates = [
    {
      chapter: "Atomic Structure",
      q: "The radius of the second Bohr orbit ($n = 2$) of $\\text{He}^+$ ion in terms of Bohr radius $a_0$ is:",
      opts: ["$a_0$", "$2a_0$", "$4a_0$", "$a_0/2$"],
      ans: "B",
      sol: "For hydrogenic species, $r_n = a_0 \\frac{n^2}{Z}$. For $\\text{He}^+$, $Z = 2$ and $n = 2$, so $r_2 = a_0 \\frac{4}{2} = 2a_0$.",
    },
    {
      chapter: "Chemical Bonding and Molecular Structure",
      q: "According to VSEPR theory, the molecular geometry and hybridisation of central atom in $\\text{XeF}_4$ are:",
      opts: [
        "Tetrahedral, $sp^3$",
        "Square planar, $sp^3d^2$",
        "See-saw, $sp^3d$",
        "Octahedral, $sp^3d^2$",
      ],
      ans: "B",
      sol: "$\\text{XeF}_4$ has 4 bond pairs and 2 lone pairs ($sp^3d^2$ steric number 6), giving a square planar molecular geometry.",
    },
    {
      chapter: "Chemical Kinetics",
      q: "For a first-order reaction with rate constant $k = 0.693\\text{ min}^{-1}$, the time required for $75\\%$ completion is:",
      opts: ["$1\\text{ min}$", "$2\\text{ min}$", "$3\\text{ min}$", "$4\\text{ min}$"],
      ans: "B",
      sol: "Half-life $t_{1/2} = \\frac{\\ln 2}{k} = \\frac{0.693}{0.693} = 1\\text{ min}$. Time for $75\\%$ completion is $2 t_{1/2} = 2\\text{ min}$.",
    },
    {
      chapter: "Coordination Compounds",
      q: "The spin-only magnetic moment (in BM) of $[\\text{Fe}(\\text{CN})_6]^{3-}$ complex ion is closest to:",
      opts: ["$0$", "$1.73$", "$3.87$", "$5.92$"],
      ans: "B",
      sol: "$\\text{Fe}^{3+}$ is $3d^5$. With strong-field $\\text{CN}^-$ ligand, low-spin $t_{2g}^5 e_g^0$ has $n = 1$ unpaired electron. $\\mu = \\sqrt{1(1+2)} = \\sqrt{3} \\approx 1.73\\text{ BM}$.",
    },
    {
      chapter: "Equilibrium",
      q: "At $298\\text{ K}$, the pH of an aqueous $10^{-3}\\text{ M } \\text{HCl}$ solution assuming complete dissociation is:",
      opts: ["$2$", "$3$", "$4$", "$11$"],
      ans: "B",
      sol: "$[\\text{H}^+] = 10^{-3}\\text{ M} \\implies \\text{pH} = -\\log_{10}(10^{-3}) = 3$.",
    },
  ];

  const mathTemplates = [
    {
      chapter: "Matrices and Determinants",
      q: "If $A$ is a $3 \\times 3$ matrix with $\\det(A) = 5$, then $\\det(\\text{adj}(A))$ equals:",
      opts: ["$5$", "$25$", "$125$", "$15$"],
      ans: "B",
      sol: "For an $n \\times n$ matrix, $\\det(\\text{adj}(A)) = (\\det A)^{n-1}$. Here $n = 3$, so $5^{3-1} = 25$.",
    },
    {
      chapter: "Limits, Continuity and Differentiability",
      q: "Evaluate $\\lim_{x \\to 0} \\frac{1 - \\cos(2x)}{x^2}$:",
      opts: ["$0$", "$1$", "$2$", "$4$"],
      ans: "C",
      sol: "$1 - \\cos(2x) = 2\\sin^2 x$, hence $\\lim_{x \\to 0} \\frac{2\\sin^2 x}{x^2} = 2 \\times 1^2 = 2$.",
    },
    {
      chapter: "Integral Calculus",
      q: "The definite integral $I = \\int_0^{\\pi/2} \\frac{\\sin^3 x}{\\sin^3 x + \\cos^3 x}\\,dx$ is equal to:",
      opts: ["$\\pi/2$", "$\\pi/4$", "$\\pi/6$", "$1$"],
      ans: "B",
      sol: "Using King's property $I = \\int_0^{\\pi/2} \\frac{\\cos^3 x}{\\cos^3 x + \\sin^3 x}\\,dx$, adding gives $2I = \\int_0^{\\pi/2} 1\\,dx = \\pi/2 \\implies I = \\pi/4$.",
    },
    {
      chapter: "Vector Algebra",
      q: "If $\\vec{a} = 2\\hat{i} - \\hat{j} + 2\\hat{k}$ and $\\vec{b} = \\hat{i} + 2\\hat{j} + 2\\hat{k}$, then $\\vec{a} \\cdot \\vec{b}$ is:",
      opts: ["$2$", "$4$", "$6$", "$0$"],
      ans: "B",
      sol: "$\\vec{a} \\cdot \\vec{b} = (2)(1) + (-1)(2) + (2)(2) = 2 - 2 + 4 = 4$.",
    },
    {
      chapter: "Sequences and Series",
      q: "The sum of the infinite geometric series $1 + \\frac{1}{3} + \\frac{1}{9} + \\frac{1}{27} + \\dots$ is:",
      opts: ["$4/3$", "$3/2$", "$2$", "$5/3$"],
      ans: "B",
      sol: "$S_\\infty = \\frac{a}{1 - r} = \\frac{1}{1 - 1/3} = \\frac{3}{2}$.",
    },
  ];

  const subjects: Array<{
    code: "physics" | "chemistry" | "mathematics";
    templates: typeof physicsTemplates;
    numericalBase: Array<{
      chapter: string;
      q: string;
      ans: string;
      sol: string;
    }>;
  }> = [
    {
      code: "physics",
      templates: physicsTemplates,
      numericalBase: [
        {
          chapter: "Rotational Motion",
          q: "A solid sphere of mass $5\\text{ kg}$ and radius $2\\text{ m}$ rotates about its diameter. Find its moment of inertia $I$ in $\\text{kg}\\cdot\\text{m}^2$.",
          ans: "8",
          sol: "$I = \\frac{2}{5}MR^2 = \\frac{2}{5} \\times 5 \\times 4 = 8\\text{ kg}\\cdot\\text{m}^2$.",
        },
        {
          chapter: "Thermodynamics and Kinetic Theory",
          q: "An ideal Carnot engine operates between $600\\text{ K}$ and $300\\text{ K}$. Find its percentage thermal efficiency.",
          ans: "50",
          sol: "$\\eta = (1 - T_C/T_H) \\times 100 = (1 - 300/600) \\times 100 = 50\\%$.",
        },
        {
          chapter: "Oscillations and Waves",
          q: "A spring of force constant $k = 200\\text{ N/m}$ is stretched by $0.1\\text{ m}$. Calculate the elastic potential energy stored (in Joules).",
          ans: "1",
          sol: "$U = \\frac{1}{2}kx^2 = 0.5 \\times 200 \\times 0.01 = 1\\text{ J}$.",
        },
        {
          chapter: "Ray and Wave Optics",
          q: "An object is placed $30\\text{ cm}$ in front of a convex lens of focal length $15\\text{ cm}$. Find the image distance $v$ in $\\text{cm}$.",
          ans: "30",
          sol: "$\\frac{1}{v} - \\frac{1}{-30} = \\frac{1}{15} \\implies \\frac{1}{v} = \\frac{1}{30} \\implies v = 30\\text{ cm}$.",
        },
        {
          chapter: "Electromagnetic Induction and AC",
          q: "Magnetic flux through a $10$-turn coil changes uniformly from $0.8\\text{ Wb}$ to $0.2\\text{ Wb}$ in $0.5\\text{ s}$. Find the magnitude of induced EMF in Volts.",
          ans: "12",
          sol: "$|\\mathcal{E}| = N \\frac{|\\Delta \\Phi|}{\\Delta t} = 10 \\times \\frac{0.6}{0.5} = 12\\text{ V}$.",
        },
      ],
    },
    {
      code: "chemistry",
      templates: chemistryTemplates,
      numericalBase: [
        {
          chapter: "Some Basic Concepts of Chemistry (Mole Concept)",
          q: "Calculate the number of moles of $\\text{CO}_2$ present in $88\\text{ g}$ of $\\text{CO}_2$ (molar mass $= 44\\text{ g/mol}$).",
          ans: "2",
          sol: "$n = 88 / 44 = 2\\text{ mol}$.",
        },
        {
          chapter: "Chemical Thermodynamics",
          q: "In a process, a system absorbs $50\\text{ kJ}$ of heat and performs $20\\text{ kJ}$ of expansion work. Find $\\Delta U$ in $\\text{kJ}$.",
          ans: "30",
          sol: "By First Law, $\\Delta U = q + w = 50 - 20 = 30\\text{ kJ}$.",
        },
        {
          chapter: "Solutions",
          q: "What is the van't Hoff factor $i$ for completely dissociated $\\text{K}_2\\text{SO}_4$ in dilute aqueous solution?",
          ans: "3",
          sol: "$\\text{K}_2\\text{SO}_4 \\to 2\\text{K}^+ + \\text{SO}_4^{2-}$, yielding $i = 3$ ions per formula unit.",
        },
        {
          chapter: "Redox Reactions and Electrochemistry",
          q: "Find the oxidation state of $\\text{Cr}$ in $\\text{K}_2\\text{Cr}_2\\text{O}_7$.",
          ans: "6",
          sol: "$2(+1) + 2x + 7(-2) = 0 \\implies 2x = 12 \\implies x = +6$.",
        },
        {
          chapter: "General Organic Chemistry and Hydrocarbons",
          q: "How many $\\pi$-bonds are present in one molecule of benzene ($\\text{C}_6\\text{H}_6$) in its Kekule representation?",
          ans: "3",
          sol: "Kekule structure of benzene contains 3 alternating $\\pi$-bonds (degree of unsaturation $= 4$, 1 ring + 3 $\\pi$-bonds).",
        },
      ],
    },
    {
      code: "mathematics",
      templates: mathTemplates,
      numericalBase: [
        {
          chapter: "Permutations, Combinations and Binomial Theorem",
          q: "Find the coefficient of $x^3$ in the binomial expansion of $(1 + x)^6$.",
          ans: "20",
          sol: "$\\binom{6}{3} = \\frac{6 \\times 5 \\times 4}{3 \\times 2 \\times 1} = 20$.",
        },
        {
          chapter: "Complex Numbers and Quadratic Equations",
          q: "If $\\alpha, \\beta$ are the roots of $x^2 - 7x + 10 = 0$, find $\\alpha^2 + \\beta^2$.",
          ans: "29",
          sol: "$\\alpha^2 + \\beta^2 = (\\alpha + \\beta)^2 - 2\\alpha\\beta = 49 - 20 = 29$.",
        },
        {
          chapter: "Applications of Derivatives",
          q: "Find the minimum value of $f(x) = x^2 - 6x + 14$ for $x \\in \\mathbb{R}$.",
          ans: "5",
          sol: "$f(x) = (x - 3)^2 + 5 \\ge 5$, minimum value is $5$ at $x = 3$.",
        },
        {
          chapter: "Coordinate Geometry (Straight Lines & Circles)",
          q: "Find the radius of the circle $x^2 + y^2 - 6x + 8y = 0$.",
          ans: "5",
          sol: "Centre is $(3, -4)$ and $c = 0$, so $r = \\sqrt{3^2 + (-4)^2 - 0} = 5$.",
        },
        {
          chapter: "Statistics and Probability",
          q: "If two fair six-sided dice are rolled simultaneously, let $P$ be the probability of obtaining a sum of $7$. Evaluate $6P$.",
          ans: "1",
          sol: "There are $6$ favourable outcomes out of $36$, so $P = 1/6 \\implies 6P = 1$.",
        },
      ],
    },
  ];

  let qNum = 1;
  const diffs: Array<"easy" | "moderate" | "hard"> = ["easy", "moderate", "hard"];

  for (const subj of subjects) {
    // Section A: 20 MCQs
    for (let i = 0; i < 20; i++) {
      const tpl = subj.templates[i % subj.templates.length];
      const variantCycle = Math.floor(i / subj.templates.length) + 1;
      const page = Math.ceil(qNum / 8);
      items.push({
        question_number: qNum,
        subject_code: subj.code,
        chapter_name: tpl.chapter,
        section: "A",
        question_type: "mcq",
        difficulty: diffs[i % 3],
        question_text:
          variantCycle === 1
            ? tpl.q
            : `[Set Variant ${variantCycle}] ${tpl.q}`,
        options: [
          { label: "A", text: tpl.opts[0] },
          { label: "B", text: tpl.opts[1] },
          { label: "C", text: tpl.opts[2] },
          { label: "D", text: tpl.opts[3] },
        ],
        accepted_answers: [tpl.ans],
        solution_text: tpl.sol,
        pdf_page: page,
      });
      qNum += 1;
    }

    // Section B: 5 Numerical-value questions
    for (let j = 0; j < 5; j++) {
      const numTpl = subj.numericalBase[j];
      const page = Math.ceil(qNum / 8);
      items.push({
        question_number: qNum,
        subject_code: subj.code,
        chapter_name: numTpl.chapter,
        section: "B",
        question_type: "numerical",
        difficulty: diffs[(j + 1) % 3],
        question_text: numTpl.q,
        accepted_answers: [numTpl.ans],
        solution_text: numTpl.sol,
        pdf_page: page,
      });
      qNum += 1;
    }
  }

  return items;
}

async function buildFixturePdfBytes(
  title: string,
  questions: GeneratedFixtureQuestion[]
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const boldFont = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const perPage = 8;
  const totalPages = Math.max(1, Math.ceil(questions.length / perPage));

  for (let p = 0; p < totalPages; p++) {
    const page = pdfDoc.addPage([595.28, 841.89]); // A4
    page.drawText(`JEE DUO — ${title} (Page ${p + 1} of ${totalPages})`, {
      x: 40,
      y: 800,
      size: 11,
      font: boldFont,
      color: rgb(0.1, 0.1, 0.15),
    });

    const slice = questions.slice(p * perPage, (p + 1) * perPage);
    let cursorY = 768;

    for (const q of slice) {
      const cleanText = q.question_text
        .replace(/\\[a-zA-Z]+/g, " ")
        .replace(/[${}^_]/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 110);

      page.drawText(
        `Q${q.question_number}. [${q.subject_code.toUpperCase()} - Sec ${q.section} - ${q.question_type.toUpperCase()}]`,
        {
          x: 40,
          y: cursorY,
          size: 9.5,
          font: boldFont,
          color: rgb(0.15, 0.2, 0.55),
        }
      );
      cursorY -= 14;
      page.drawText(cleanText, {
        x: 48,
        y: cursorY,
        size: 8.5,
        font,
        color: rgb(0.12, 0.12, 0.12),
      });
      cursorY -= 14;
      if (q.options) {
        const optSummary = q.options
          .map((o) => `(${o.label}) ${o.text.replace(/[${}\\]/g, "").slice(0, 18)}`)
          .join("   ");
        page.drawText(optSummary.slice(0, 105), {
          x: 48,
          y: cursorY,
          size: 8,
          font,
          color: rgb(0.28, 0.28, 0.32),
        });
        cursorY -= 18;
      } else {
        page.drawText("[Numerical Value Entry]", {
          x: 48,
          y: cursorY,
          size: 8,
          font,
          color: rgb(0.28, 0.28, 0.32),
        });
        cursorY -= 18;
      }
    }
  }

  return pdfDoc.save();
}

async function insertFixtureTest(
  tx: SqlClient,
  params: {
    adminId: string;
    title: string;
    description: string;
    category: "full_mock" | "subject_test" | "chapter_test";
    durationSeconds: number;
    presentationMode: "structured" | "original_pdf" | "hybrid";
    questions: GeneratedFixtureQuestion[];
    examYear?: number;
    examShift?: string;
  }
) {
  const existing = await tx.query<{ id: string }>(
    `SELECT id FROM public.tests WHERE title = $1 LIMIT 1`,
    [params.title]
  );
  if (existing.rows.length > 0) return;

  const subjRows = await tx.query<{ id: string; code: string }>(
    `SELECT id, code FROM public.subjects`
  );
  const subjMap = new Map(subjRows.rows.map((s) => [s.code, s.id]));

  const chapRows = await tx.query<{ id: string; name: string }>(
    `SELECT id, name FROM public.chapters`
  );
  const chapMap = new Map(chapRows.rows.map((c) => [c.name, c.id]));

  const maxMarks = params.questions.length * 4;
  const primarySubjectId =
    params.category !== "full_mock"
      ? subjMap.get(params.questions[0]?.subject_code ?? "physics") ?? null
      : null;

  const testRes = await tx.query<{ id: string }>(
    `INSERT INTO public.tests (
       title, description, category, primary_subject_id, source, exam_year, exam_shift,
       difficulty, status, is_dev_fixture, created_by
     ) VALUES ($1, $2, $3, $4, 'JEE DUO Development Fixture', $5, $6, 'moderate', 'published', true, $7)
     RETURNING id`,
    [
      params.title,
      params.description,
      params.category,
      primarySubjectId,
      params.examYear ?? 2026,
      params.examShift ?? "Shift 1",
      params.adminId,
    ]
  );
  const testId = testRes.rows[0].id;

  const verRes = await tx.query<{ id: string }>(
    `INSERT INTO public.test_versions (
       test_id, version_number, presentation_mode, duration_seconds, maximum_marks,
       total_questions, marking_policy, instructions, publication_status, published_at
     ) VALUES ($1, 1, $2, $3, $4, $5, $6::jsonb, $7, 'published', now())
     RETURNING id`,
    [
      testId,
      params.presentationMode,
      params.durationSeconds,
      maxMarks,
      params.questions.length,
      JSON.stringify(DEFAULT_JEE_MARKING_POLICY),
      "Standard JEE Main CBT marking applies: +4 for every correct response, -1 for every incorrect response (both Section A MCQs and Section B Numerical questions), and 0 for unattempted questions.",
    ]
  );
  const versionId = verRes.rows[0].id;

  await tx.query(
    `UPDATE public.tests SET active_version_id = $1 WHERE id = $2`,
    [versionId, testId]
  );

  // Generate & store a real private PDF question paper for split-screen Original PDF mode
  const pdfBytes = await buildFixturePdfBytes(params.title, params.questions);
  const pdfStoragePath = `fixtures/${versionId}/question-paper.pdf`;
  await uploadPrivateObject({
    bucket: "exam-papers",
    objectPath: pdfStoragePath,
    data: pdfBytes,
    mimeType: "application/pdf",
  });

  const totalPages = Math.max(1, Math.ceil(params.questions.length / 8));
  await tx.query(
    `INSERT INTO public.test_files (
       test_version_id, file_type, original_filename, mime_type, file_size_bytes,
       bucket_name, storage_path, page_count, uploaded_by
     ) VALUES ($1, 'question_paper', 'question-paper.pdf', 'application/pdf', $2, 'exam-papers', $3, $4, $5)`,
    [versionId, pdfBytes.byteLength, pdfStoragePath, totalPages, params.adminId]
  );

  for (const q of params.questions) {
    const subjectId = subjMap.get(q.subject_code)!;
    const chapterId = chapMap.get(q.chapter_name) ?? null;
    const slotOnPage = (q.question_number - 1) % 8;
    const bbox = {
      x: 0.05,
      y: Math.min(0.88, 0.08 + slotOnPage * 0.1),
      width: 0.9,
      height: 0.09,
    };

    const qRes = await tx.query<{ id: string }>(
      `INSERT INTO public.questions (
         test_version_id, question_number, subject_id, chapter_id, chapter_tag_verified,
         section, question_type, question_text, difficulty, positive_marks, negative_marks,
         pdf_page, pdf_bounding_box, verification_status
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 4, 1, $10, $11::jsonb, 'verified')
       RETURNING id`,
      [
        versionId,
        q.question_number,
        subjectId,
        chapterId,
        Boolean(chapterId),
        q.section,
        q.question_type,
        q.question_text,
        q.difficulty,
        q.pdf_page,
        JSON.stringify(bbox),
      ]
    );
    const questionId = qRes.rows[0].id;

    if (q.options) {
      for (let idx = 0; idx < q.options.length; idx++) {
        const opt = q.options[idx];
        await tx.query(
          `INSERT INTO public.question_options (question_id, option_label, option_text, display_order)
           VALUES ($1, $2, $3, $4)`,
          [questionId, opt.label, opt.text, idx + 1]
        );
      }
    }

    await tx.query(
      `INSERT INTO public.answer_keys (
         question_id, accepted_answers, evaluation_type, tolerance, rounding_rule,
         dropped_status, verification_status, updated_by
       ) VALUES ($1, $2::jsonb, $3, 0, 'none', 'active', 'verified', $4)`,
      [
        questionId,
        JSON.stringify(q.accepted_answers),
        q.question_type === "mcq" ? "single_option" : "exact_numeric",
        params.adminId,
      ]
    );

    await tx.query(
      `INSERT INTO public.solutions (question_id, solution_text, source_reference)
       VALUES ($1, $2, 'JEE DUO Verified Solution Bank')`,
      [questionId, q.solution_text]
    );
  }
}

/**
 * Seeds explicitly labelled `[DEV FIXTURE]` examinations when running in non-production
 * development/test mode and an administrator account has been activated.
 * Never seeds fake user scores or attempts.
 */
export async function ensureDevFixturesForAdmin(adminUserId: string): Promise<void> {
  if (!shouldSeedDevFixtures()) return;

  const full75 = build75QuestionMockSet();
  const physics10 = full75
    .filter((q) => q.subject_code === "physics")
    .slice(0, 10)
    .map((q, idx) => ({
      ...q,
      question_number: idx + 1,
      pdf_page: Math.ceil((idx + 1) / 8),
    }));

  const rapid3 = full75.slice(0, 3).map((q, idx) => ({
    ...q,
    question_number: idx + 1,
    pdf_page: 1,
  }));

  await withServiceTransaction(async (tx) => {
    await insertFixtureTest(tx, {
      adminId: adminUserId,
      title: "[DEV FIXTURE] JEE Main 2026 Full Syllabus Mock — Session 1 Shift 1",
      description:
        "Complete 75-question JEE Main CBT Mock (Physics 25, Chemistry 25, Mathematics 25) with both Structured CBT and Original PDF Split-Screen support. Explicitly labelled development fixture.",
      category: "full_mock",
      durationSeconds: 180 * 60,
      presentationMode: "hybrid",
      questions: full75,
      examYear: 2026,
      examShift: "Jan Shift 1",
    });

    await insertFixtureTest(tx, {
      adminId: adminUserId,
      title: "[DEV FIXTURE] Physics Subject Test — Mechanics & Electromagnetism",
      description:
        "10-question Physics subject evaluation covering Kinematics, Laws of Motion, Electrostatics, and Current Electricity.",
      category: "subject_test",
      durationSeconds: 30 * 60,
      presentationMode: "hybrid",
      questions: physics10,
      examYear: 2026,
      examShift: "Practice Set A",
    });

    await insertFixtureTest(tx, {
      adminId: adminUserId,
      title: "[DEV FIXTURE] Rapid Timer Verification Chapter Test (12s)",
      description:
        "Short-duration 12-second fixture strictly for verifying server-authoritative deadline enforcement and automatic submission.",
      category: "chapter_test",
      durationSeconds: 12,
      presentationMode: "structured",
      questions: rapid3,
      examYear: 2026,
      examShift: "QA Fixture",
    });
  });
}
