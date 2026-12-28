"use client";

import * as React from "react";
import { Calculator, RefreshCw, Save, Upload } from "lucide-react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
  Label,
  SelectField,
  Textarea,
} from "@/components/ui/primitives";
import {
  DEFAULT_CANDIDATE_POPULATION,
  DEFAULT_OVERALL_300_REFERENCE,
  estimateAIR,
  estimatePercentile,
  formatIndianNumber,
  formatPercentile,
  getPercentileDisclosureText,
  type PercentilePoint,
  type StoredPercentileDataset,
  type StudentTargetsMap,
} from "@/lib/engine/percentile";
import type { SubjectCode } from "@/lib/types";

export function PercentileConfigClient() {
  const [datasets, setDatasets] = React.useState<StoredPercentileDataset[]>([]);
  const [population, setPopulation] = React.useState<number>(
    DEFAULT_CANDIDATE_POPULATION
  );
  const [targets, setTargets] = React.useState<StudentTargetsMap>({
    kunal: { target_percentile: 99.0, target_air: 15001 },
    vaishnavi: { target_percentile: 99.0, target_air: 15001 },
  });
  const [logs, setLogs] = React.useState<Array<Record<string, unknown>>>([]);
  const [loading, setLoading] = React.useState(true);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  // Live preview state
  const [previewScore, setPreviewScore] = React.useState<string>("150");
  const [previewDatasetId, setPreviewDatasetId] = React.useState<string>("");

  // New dataset form state
  const [dsName, setDsName] = React.useState("");
  const [dsSource, setDsSource] = React.useState("");
  const [dsScope, setDsScope] = React.useState<"overall" | "subject">("overall");
  const [dsSubject, setDsSubject] = React.useState<SubjectCode>("physics");
  const [dsTier, setDsTier] = React.useState<string>("moderate");
  const [dsYear, setDsYear] = React.useState<string>("");
  const [dsShift, setDsShift] = React.useState<string>("");
  const [dsDefault, setDsDefault] = React.useState<boolean>(false);
  const [dsRawPoints, setDsRawPoints] = React.useState<string>(
    "marks,percentile\n-75,0.000\n0,8.000\n100,88.000\n140,95.500\n160,97.500\n200,99.300\n300,100.000"
  );

  // Recalculation form state
  const [recalcReason, setRecalcReason] = React.useState(
    "Updated reference calibration dataset"
  );
  const [recalcBusy, setRecalcBusy] = React.useState(false);

  const loadAll = React.useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/admin/percentile");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to load configuration.");
      setDatasets(data.datasets ?? []);
      setPopulation(
        Number(data.assumed_candidate_population) || DEFAULT_CANDIDATE_POPULATION
      );
      if (data.student_targets && Object.keys(data.student_targets).length > 0) {
        setTargets(data.student_targets);
      }
      setLogs(data.recalculation_logs ?? []);
      if (data.datasets?.length > 0 && !previewDatasetId) {
        setPreviewDatasetId(data.datasets[0].id);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load.");
    } finally {
      setLoading(false);
    }
  }, [previewDatasetId]);

  React.useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const activePreviewDataset = React.useMemo(() => {
    return (
      datasets.find((d) => d.id === previewDatasetId) ??
      datasets[0] ?? {
        id: "default",
        name: "Default Illustrative 300-Mark Model",
        version_number: 1,
        points: DEFAULT_OVERALL_300_REFERENCE,
      }
    );
  }, [datasets, previewDatasetId]);

  const previewResult = React.useMemo(() => {
    const score = Number(previewScore);
    if (!Number.isFinite(score)) return { error: "Enter a valid numeric score." };
    try {
      const p = estimatePercentile(score, activePreviewDataset.points);
      const air = estimateAIR(p, population);
      return { percentile: p, air };
    } catch (e) {
      return { error: e instanceof Error ? e.message : "Out of range" };
    }
  }, [previewScore, activePreviewDataset, population]);

  const parseRawPoints = (raw: string): PercentilePoint[] => {
    const trimmed = raw.trim();
    if (trimmed.startsWith("[")) {
      const parsed = JSON.parse(trimmed);
      if (!Array.isArray(parsed)) throw new Error("JSON must be an array of {marks, percentile}.");
      return parsed.map((row) => ({
        marks: Number(row.marks),
        percentile: Number(row.percentile),
      }));
    }
    const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
    const points: PercentilePoint[] = [];
    for (const line of lines) {
      if (/marks/i.test(line) && /percentile/i.test(line)) continue;
      const parts = line.split(/[,\t]/).map((s) => s.trim());
      if (parts.length >= 2) {
        points.push({
          marks: Number(parts[0]),
          percentile: Number(parts[1]),
        });
      }
    }
    return points;
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/admin/percentile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_config",
          assumed_candidate_population: Number(population),
          student_targets: targets,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to save configuration.");
      setNotice("Saved candidate population and individual percentile/AIR targets.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed.");
    }
  };

  const handleCreateDataset = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const points = parseRawPoints(dsRawPoints);
      const res = await fetch("/api/admin/percentile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create_dataset",
          name: dsName,
          source_label: dsSource || "Administrator Reference Dataset",
          dataset_scope: dsScope,
          subject_code: dsScope === "subject" ? dsSubject : null,
          difficulty_tier: dsTier,
          exam_year: dsYear ? Number(dsYear) : null,
          exam_shift: dsShift || null,
          is_illustrative: false,
          is_default: dsDefault,
          points,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to create dataset.");
      setNotice(
        `Created versioned dataset "${data.dataset.name}" (v${data.dataset.version_number}). Historical attempts were not altered.`
      );
      setDsName("");
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Invalid dataset.");
    }
  };

  const handleRecalculate = async () => {
    setError(null);
    setNotice(null);
    setRecalcBusy(true);
    try {
      const res = await fetch("/api/admin/percentile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "recalculate",
          dataset_id: previewDatasetId || null,
          reason: recalcReason,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Recalculation failed.");
      setNotice(
        `Auditable recalculation complete: updated ${data.affectedCount} stored result record(s).`
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Recalculation failed.");
    } finally {
      setRecalcBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            Estimated Percentile &amp; AIR Engine
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Configure versioned marks-to-percentile reference curves, candidate population, and student targets.
          </p>
        </div>
        <Badge variant="outline" className="tabular-nums">
          Population: {formatIndianNumber(population)}
        </Badge>
      </div>

      <p className="text-xs text-muted-foreground border border-border rounded-lg px-3 py-2 bg-surface">
        {getPercentileDisclosureText(population)}
      </p>

      {error ? (
        <div role="alert" className="p-3 rounded-lg border border-error/40 bg-error/10 text-error text-xs">
          {error}
        </div>
      ) : null}

      {notice ? (
        <div className="p-3 rounded-lg border border-success/40 bg-success/10 text-success text-xs">
          {notice}
        </div>
      ) : null}

      {/* 1. Population, Targets & Live Preview */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Save className="h-4 w-4 text-accent" />
              Candidate Population &amp; Student Targets
            </CardTitle>
            <CardDescription>
              Default assumed population is 15,00,000 unique JEE Main candidates.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSaveConfig} className="space-y-4">
              <div>
                <Label>Assumed Total Unique Candidates (N)</Label>
                <Input
                  data-testid="percentile-population-input"
                  type="number"
                  min={1}
                  value={population}
                  onChange={(e) => setPopulation(Number(e.target.value) || DEFAULT_CANDIDATE_POPULATION)}
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>Kunal Target Percentile</Label>
                  <Input
                    type="number"
                    step="0.001"
                    min={0}
                    max={100}
                    value={targets.kunal?.target_percentile ?? ""}
                    onChange={(e) =>
                      setTargets((prev) => ({
                        ...prev,
                        kunal: {
                          ...prev.kunal,
                          target_percentile: e.target.value ? Number(e.target.value) : null,
                          target_air: prev.kunal?.target_air ?? null,
                        },
                      }))
                    }
                  />
                </div>
                <div>
                  <Label>Kunal Target AIR</Label>
                  <Input
                    type="number"
                    min={1}
                    value={targets.kunal?.target_air ?? ""}
                    onChange={(e) =>
                      setTargets((prev) => ({
                        ...prev,
                        kunal: {
                          ...prev.kunal,
                          target_percentile: prev.kunal?.target_percentile ?? null,
                          target_air: e.target.value ? Number(e.target.value) : null,
                        },
                      }))
                    }
                  />
                </div>
                <div>
                  <Label>Vaishnavi Target Percentile</Label>
                  <Input
                    type="number"
                    step="0.001"
                    min={0}
                    max={100}
                    value={targets.vaishnavi?.target_percentile ?? ""}
                    onChange={(e) =>
                      setTargets((prev) => ({
                        ...prev,
                        vaishnavi: {
                          ...prev.vaishnavi,
                          target_percentile: e.target.value ? Number(e.target.value) : null,
                          target_air: prev.vaishnavi?.target_air ?? null,
                        },
                      }))
                    }
                  />
                </div>
                <div>
                  <Label>Vaishnavi Target AIR</Label>
                  <Input
                    type="number"
                    min={1}
                    value={targets.vaishnavi?.target_air ?? ""}
                    onChange={(e) =>
                      setTargets((prev) => ({
                        ...prev,
                        vaishnavi: {
                          ...prev.vaishnavi,
                          target_percentile: prev.vaishnavi?.target_percentile ?? null,
                          target_air: e.target.value ? Number(e.target.value) : null,
                        },
                      }))
                    }
                  />
                </div>
              </div>
              <Button type="submit" size="sm">
                Save Population &amp; Targets
              </Button>
            </form>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Calculator className="h-4 w-4 text-accent" />
              Live Percentile &amp; AIR Preview
            </CardTitle>
            <CardDescription>
              Test piecewise linear interpolation and rank conversion deterministically.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <Label>Reference Dataset</Label>
                <SelectField
                  value={previewDatasetId}
                  onChange={(e) => setPreviewDatasetId(e.target.value)}
                >
                  {datasets.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name} (v{d.version_number})
                    </option>
                  ))}
                </SelectField>
              </div>
              <div>
                <Label>Raw Score</Label>
                <Input
                  data-testid="percentile-preview-score"
                  type="number"
                  step="1"
                  value={previewScore}
                  onChange={(e) => setPreviewScore(e.target.value)}
                />
              </div>
            </div>

            {"error" in previewResult ? (
              <p className="text-xs text-error">{previewResult.error}</p>
            ) : (
              <div className="grid grid-cols-2 gap-3 p-3 rounded-lg border border-border bg-elevated">
                <div>
                  <p className="text-xs text-muted-foreground">Estimated Percentile</p>
                  <p
                    data-testid="percentile-preview-output"
                    className="text-xl font-semibold tabular-nums"
                  >
                    {formatPercentile(previewResult.percentile)}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Estimated AIR</p>
                  <p
                    data-testid="air-preview-output"
                    className="text-xl font-semibold tabular-nums"
                  >
                    {formatIndianNumber(previewResult.air)}
                  </p>
                </div>
              </div>
            )}

            <div className="pt-2 border-t border-border space-y-2">
              <Label>Explicit Auditable Recalculation</Label>
              <div className="flex gap-2">
                <Input
                  value={recalcReason}
                  onChange={(e) => setRecalcReason(e.target.value)}
                  placeholder="Reason for recalculating stored results"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={recalcBusy}
                  onClick={handleRecalculate}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Recalculate
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* 2. Import New Versioned Reference Dataset */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Upload className="h-4 w-4 text-accent" />
            Import Versioned Reference Dataset (CSV or JSON)
          </CardTitle>
          <CardDescription>
            Supports overall 300-mark models, independent 100-mark subject curves, and shift/difficulty calibrations.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleCreateDataset} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <Label>Dataset Name</Label>
                <Input
                  required
                  value={dsName}
                  onChange={(e) => setDsName(e.target.value)}
                  placeholder="e.g. JEE Main 2025 Jan Shift 1"
                />
              </div>
              <div>
                <Label>Source Label</Label>
                <Input
                  value={dsSource}
                  onChange={(e) => setDsSource(e.target.value)}
                  placeholder="e.g. Verified Historical Shift Data"
                />
              </div>
              <div>
                <Label>Scope</Label>
                <SelectField
                  value={dsScope}
                  onChange={(e) =>
                    setDsScope(e.target.value === "subject" ? "subject" : "overall")
                  }
                >
                  <option value="overall">Overall (300 marks)</option>
                  <option value="subject">Subject-Specific (100 marks)</option>
                </SelectField>
              </div>
              {dsScope === "subject" ? (
                <div>
                  <Label>Subject</Label>
                  <SelectField
                    value={dsSubject}
                    onChange={(e) => setDsSubject(e.target.value as SubjectCode)}
                  >
                    <option value="physics">Physics</option>
                    <option value="chemistry">Chemistry</option>
                    <option value="mathematics">Mathematics</option>
                  </SelectField>
                </div>
              ) : (
                <div>
                  <Label>Difficulty / Calibration Tier</Label>
                  <SelectField
                    value={dsTier}
                    onChange={(e) => setDsTier(e.target.value)}
                  >
                    <option value="easy">Easy</option>
                    <option value="moderate">Moderate</option>
                    <option value="difficult">Difficult</option>
                    <option value="historical_year">Historical Year</option>
                    <option value="historical_shift">Historical Shift</option>
                  </SelectField>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-center">
              <div>
                <Label>Exam Year (optional)</Label>
                <Input
                  type="number"
                  value={dsYear}
                  onChange={(e) => setDsYear(e.target.value)}
                  placeholder="2025"
                />
              </div>
              <div>
                <Label>Exam Shift (optional)</Label>
                <Input
                  value={dsShift}
                  onChange={(e) => setDsShift(e.target.value)}
                  placeholder="Jan 24 Shift 1"
                />
              </div>
              <label className="flex items-center gap-2 text-xs mt-5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={dsDefault}
                  onChange={(e) => setDsDefault(e.target.checked)}
                />
                Set as default overall reference model
              </label>
            </div>

            <div>
              <Label>Reference Points (CSV `marks,percentile` or JSON array)</Label>
              <Textarea
                rows={5}
                value={dsRawPoints}
                onChange={(e) => setDsRawPoints(e.target.value)}
                className="font-mono text-xs"
              />
            </div>

            <Button type="submit" size="sm">
              Create Versioned Dataset
            </Button>
          </form>
        </CardContent>
      </Card>

      {/* 3. Active Datasets & Audit Log */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              Active Reference Datasets ({loading ? "…" : datasets.length})
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {datasets.map((d) => (
              <div
                key={d.id}
                className="flex items-center justify-between gap-2 p-2.5 rounded-lg border border-border text-xs"
              >
                <div>
                  <p className="font-medium">
                    {d.name}{" "}
                    <span className="text-muted-foreground">v{d.version_number}</span>
                  </p>
                  <p className="text-muted-foreground">
                    {d.dataset_scope === "subject"
                      ? `Subject: ${d.subject_code}`
                      : `Overall (${d.difficulty_tier ?? "calibrated"})`}{" "}
                    • {d.points.length} points ({d.min_marks} to {d.max_marks})
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  {d.is_default ? <Badge variant="success">Default</Badge> : null}
                  {d.is_illustrative ? (
                    <Badge variant="warning">Illustrative</Badge>
                  ) : null}
                </div>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Auditable Recalculation Log</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {logs.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                No manual recalculations recorded yet.
              </p>
            ) : (
              logs.map((l) => (
                <div
                  key={String(l.id)}
                  className="p-2.5 rounded-lg border border-border text-xs"
                >
                  <p className="font-medium">{String(l.reason)}</p>
                  <p className="text-muted-foreground">
                    Updated {String(l.affected_attempts_count)} attempt(s) • Population{" "}
                    {formatIndianNumber(Number(l.assumed_candidate_population))}
                  </p>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
