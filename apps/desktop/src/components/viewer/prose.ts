/** Typography for rendered markdown: the file viewer (F7) and the read-only
 *  reply dialog (F10) share it so a reply reads like a document. */
export const MARKDOWN_PROSE = `prose prose-tokens prose-sm
	prose-headings:font-semibold
	prose-h1:mt-0 prose-h1:border-b prose-h1:border-border prose-h1:pb-2
	prose-h2:border-b prose-h2:border-border prose-h2:pb-1.5
	prose-a:text-primary prose-a:no-underline hover:prose-a:underline
	prose-code:rounded prose-code:bg-secondary prose-code:px-1 prose-code:py-0.5
	prose-code:font-normal prose-code:before:content-none prose-code:after:content-none
	prose-pre:border prose-pre:border-border prose-pre:bg-secondary/40
	prose-table:text-sm prose-th:border-b prose-th:border-border prose-th:text-left
	prose-td:border-b prose-td:border-border/60
	prose-img:rounded prose-hr:border-border`;
