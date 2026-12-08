const around = (name: string) => [`pre${name}`, name, `post${name}`];
/** Scripts npm runs for each check. npm ci also runs the prepare and dependencies scripts. */
export const lifecycle = {
	install: [
		...around("install"),
		"prepublish",
		...around("prepare"),
		...around("dependencies"),
	],
	build: around("build"),
	test: around("test"),
};
