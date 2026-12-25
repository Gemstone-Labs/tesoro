import { NotFoundInShell } from "@/components/shell/NotFoundInShell";

/** Not-found renders outside the (app) layout, so it brings the app shell itself. Next sends this file's client code with every route. */
export default function NotFound() {
  return <NotFoundInShell />;
}
