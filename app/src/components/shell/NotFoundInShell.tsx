"use client";

import dynamic from "next/dynamic";

/** The app shell, wallet and chain code: fetched when a not-found page renders, never with another page. */
export const NotFoundInShell = dynamic(() => import("./NotFoundPage").then((m) => m.NotFoundPage));
