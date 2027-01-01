# Languages

Phurmur comes with English and Norwegian (bokmål). An admin chooses the language of the forum under **Admin → Forum**, and members can choose another one under **Account**. Emails and notifications are in the language of whoever gets them.

What the admin and the members write isn't translated. That includes the names of sections and your own groups, and texts in blocks.

## Adding a language

A language is a file named after its code, such as `de.json` or `pt-BR.json`. It maps every English text to its own:

```json
{
  "Sign in": "Anmelden",
  "{n} replies": "{n} Antworten"
}
```

- Keep what is between `{` and `}` as it is. You may move it within the sentence.
- A missing text shows in English, so you can start with a part.
- Dates, and the number of forms for plurals, come from the code.
- A language with more than two forms for numbers gives them together, under the English text for many: `"{n} replies": { "one": "…", "few": "…", "many": "…", "other": "…" }`. `other` has to be there.

**For your own forum**, put the file in the folder `languages` in the data folder, and start the forum again. A file with the code of a language that Phurmur has only replaces the texts in it.

**For everyone**, put it in `languages/` in this repository. `npm run languages de` prints the texts that are missing, ready to translate, and names the ones that are no longer used. The tests check that every language in the repository is complete, so a change to a text in the code needs one here as well.

## Extensions

An extension has its own files, in `languages/` beside its `phurmur.json`. [EXTENSIONS.md](EXTENSIONS.md) says how it uses them. What it doesn't have is looked for in Phurmur's own texts.
