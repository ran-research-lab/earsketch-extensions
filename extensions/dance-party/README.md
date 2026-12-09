# Dance Party

Adds a `fitDance()` function to the EarSketch API. A dancer in the side panel performs the moves in time
with the song.

```python
fitDance("WAVE", 1, 3)   # wave from measure 1 up to measure 3
fitDance("DISCO", 3, 5)
```

Moves: `WAVE`, `CLAP`, `JUMP`, `SWAY`, `DISCO`, `SPIN`. Like `fitMedia()`, `end` is the measure where the
move stops. When two calls overlap, the later one wins.

This extension shows how an extension adds API functions: it lists them under `api_functions` in
`public/es-ext.json`, asks for the `provideApiFunctions` permission, and answers calls with
`provideApiFunctions()` from `@earsketch/extension-sdk`.

```sh
npm run dev --workspace dance-party
```
