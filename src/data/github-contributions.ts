export interface ContributionDay {
  date: string;
  count: number;
  level: number;
}

export interface ContributionsPayload {
  total: Record<string, number>;
  contributions: ContributionDay[];
}
