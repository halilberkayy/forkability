const around = (name: string) => [`pre${name}`, name, `post${name}`];
/** Scripts npm or pnpm runs for each check. Installing also runs the prepare and dependencies scripts. */
export const lifecycle = {
	install: [
		...around("install"),
		"prepublish",
		"pnpm:devPreinstall",
		...around("prepare"),
		...around("dependencies"),
	],
	build: around("build"),
	test: around("test"),
};
