// The keys of programs, for the walk through the contract (test/access.test.mjs).
export const make = async ({ home }) => ({ credentialId: (await home.as("service")).id });
