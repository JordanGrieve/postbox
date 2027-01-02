// next/navigation outside Next. The path is the page's own ?at=, so a harness
// can say which route it stands for.
const query = new URLSearchParams(location.search);

export const usePathname = () => query.get("at") ?? "/inbox";
export const useSearchParams = () => query;
export const useRouter = () => ({ push() {}, replace() {}, refresh() {} });
