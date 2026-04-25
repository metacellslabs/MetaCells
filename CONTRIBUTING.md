# Contributing

Thank you for considering contributing.

## Development setup

Install dependencies:

```
npm install
```

Run the app:

```
npm run start
```

## First contributions

Look for issues labeled:

- good first issue
- help wanted

These are good starting points.

## Coding guidelines

- keep changes small and focused
- write clear commit messages
- update documentation when needed
- keep new CSS close to the owner:
  - page and route styles should be imported by that page or route
  - component-specific styles should live in a colocated CSS file imported by that component
- do not add new feature-specific styles to global app stylesheets unless the rule is truly shared across unrelated parts of the app
- use existing tokens and primitives before introducing new raw colors, spacing, or one-off control styling
- for the app-specific CSS ownership rules and examples, see `apps/app/docs/frontend-css-guidelines.md`

## Pull requests

1. fork the repository
2. create a branch
3. make your changes
4. submit a pull request

## Developer Certificate of Origin (DCO)

This project uses the Developer Certificate of Origin.

All commits must include a Signed-off-by line.

Example:

```
git commit -s
```

Which produces:

```
Signed-off-by: Your Name <email@example.com>
```

## Communication

Please use GitHub Issues or Discussions for questions, suggestions, and discussions.
Please do not send direct messages.
Use GitHub Issues or Discussions so answers help everyone.

## Maintainer availability

This project is maintained in spare time.

Issues and pull requests are reviewed once per week.
Please do not expect immediate responses.
