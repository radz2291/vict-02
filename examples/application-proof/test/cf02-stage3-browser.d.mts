export interface SummarizeBrowser {
  close(): Promise<void>;
  navigate(url: string): Promise<void>;
  readDom(expression: string): Promise<unknown>;
  click(selector: string): Promise<void>;
  screenshot(file: string): Promise<void>;
  summarize(options: {
    url: string;
    input: { id: string; title: string };
    expected: string;
    screenshot?: string;
  }): Promise<{
    ui: { label: string; actionKind: string; inputs: string[] };
    posted: { actionId: string; input: { id: string; title: string } };
    output: string;
    headers: Record<string, string>;
  }>;
}

export function startSummarizeBrowser(executable: string): Promise<SummarizeBrowser>;
