// Storybook: every Account has confirmed it is 18 or older and nothing is sent. A story that asks (`parameters.screen.age`) has its entry refused by the match-flow mock.
export * from "../../../../../src/lib/chain/age-client";

export const ageCall = async (): Promise<boolean> => true;
export const requireStoredAge = async (): Promise<void> => undefined;
