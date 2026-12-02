/** Types for the source-scanning guard so the dashboard test can import it under `tsc -b`. */
export interface ApiPathFinding {
  file: string;
  line: number;
  name: string;
  text: string;
}
export function findBadApiPathInterpolations(source: string, file?: string): ApiPathFinding[];
export function check(targets?: string[]): Promise<ApiPathFinding[]>;
