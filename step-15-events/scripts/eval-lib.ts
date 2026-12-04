/**
 * Measuring retrieval (book lesson 19.16). A fixed list of questions, each with the passage a correct search must
 * return (document and line) or "abstain". Two numbers matter:
 *   found in the top three    of the questions the policies answer, how many returned the right passage;
 *   abstained correctly       of the questions they do not answer, how many returned nothing.
 * A failed question outweighs any average, so every miss is listed with what was returned instead.
 */
export type Expectation = { document: string; line: number } | "abstain";
export type EvalQuestion = { company: string; question: string; expect: Expectation };
export type EvalFile = { minimums: { foundInTopThree: number; abstainedCorrectly: number }; questions: EvalQuestion[] };
export type Hit = { document: string; line: number; similarity: number };
/** What a search returned for one question: the passages above the threshold, and the best similarity seen (for tuning). */
export type SearchResult = { abstained: boolean; passages: Hit[]; best?: number };

export type EvalReport = {
  answerable: number;
  foundInTopThree: number;
  abstainable: number;
  abstainedCorrectly: number;
  failures: string[];
  passed: boolean;
};

export async function runEval(file: EvalFile, search: (company: string, question: string) => Promise<SearchResult>): Promise<EvalReport> {
  const report: EvalReport = { answerable: 0, foundInTopThree: 0, abstainable: 0, abstainedCorrectly: 0, failures: [], passed: false };
  for (const q of file.questions) {
    const result = await search(q.company, q.question);
    const returned = result.passages.map((p) => `${p.document}:${p.line}`).join(", ") || "nothing";
    const expect = q.expect;
    if (expect === "abstain") {
      report.abstainable++;
      if (result.abstained) report.abstainedCorrectly++;
      else report.failures.push(`[${q.company}] "${q.question}" should abstain but returned ${returned}`);
    } else {
      report.answerable++;
      if (result.passages.slice(0, 3).some((p) => p.document === expect.document && p.line === expect.line)) report.foundInTopThree++;
      else report.failures.push(`[${q.company}] "${q.question}" should return ${expect.document}:${expect.line} but returned ${returned}`);
    }
  }
  report.passed = report.foundInTopThree >= file.minimums.foundInTopThree && report.abstainedCorrectly >= file.minimums.abstainedCorrectly;
  return report;
}
