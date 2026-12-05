# Plan: Auto DJ in de decks A/B

Status: uitgevoerd op branch `feat/autodj-in-decks` (tests: `apps/playout/src/autodecks.test.ts`).

## Doel

De Auto DJ zichtbaar laten draaien in de twee studio-decks (A/B), om en om per nummer,
zodat je ziet wat er gebeurt tijdens een crossfade. Overnemen en teruggeven gaan naadloos.
Alles zit achter een instelling (standaard **uit**).

## Kern

De Auto DJ-motor (`apps/playout/src/engine.ts`) blijft het geluid afspelen zoals nu
(crossfades, nieuws op het hele uur, live, events, noodlus ongewijzigd). Hij plakt op elk
nummer om en om een etiket **A** of **B**; de decks tonen wat er onder hun letter speelt.
Bij overnemen geeft de motor het lopende `Deck`-object door aan de studiospeler (zelfde
audio, geen tik); bij teruggeven neemt de motor het lopende nummer weer over.

## Gedrag (keuzes van de gebruiker)

| Situatie                | Gedrag                                                                                                                                                                            |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Auto DJ draait          | Huidig nummer "On air" in zijn deck, volgende meteen "Cued" in het andere deck.                                                                                                   |
| Crossfade               | Beide decks "On air"; dun volumebalkje naast de fader toont het Auto DJ-volume per deck.                                                                                          |
| Knoppen tijdens Auto DJ | Vergrendeld (eerst "Take manual control"). Voorbeluisteren mag wel.                                                                                                               |
| Inhoud decks            | Alles uit de wachtrij (muziek, verzoeken, nieuws, jingles). Voice-over en carts apart.                                                                                            |
| Overnemen               | Lopend nummer speelt door in zijn deck (geen fade). Ander deck wordt leeg; het volgende nummer blijft in de wachtrij. Lopende crossfade wordt afgemaakt.                          |
| Teruggeven              | Lopend nummer speelt uit, daarna normale crossfade. Een klaargezet (of gepauzeerd) nummer in het stille deck speelt de Auto DJ als volgende af. Speelt er niets: schema zoals nu. |
| Live takeover           | Deck staat op "Paused (live)".                                                                                                                                                    |
| Event                   | Event-nummers lopen om en om door de decks, label "event".                                                                                                                        |
| Noodlus                 | Decks grijs, "Emergency".                                                                                                                                                         |
| Auto DJ-paneel          | Compact: alleen knoppen als de instelling aan staat.                                                                                                                              |
| Na handmatig stuk       | Auto DJ begint in het vrije deck.                                                                                                                                                 |
| Instelling uit          | Alles zoals nu (Auto DJ fadet weg bij overnemen, vastgehouden nummer bij teruggeven).                                                                                             |

Altijd (ook met de instelling uit): handmatig afgespeelde nummers komen in de
afspeelgeschiedenis, "now playing" en statistieken (`track_started` / `track_ended`).

## Stappen

1. **Geschiedenis voor handmatige nummers** — `studio.ts` meldt start/einde; `engine.ts`
   stuurt `track_started` / `track_ended` / `now_playing`.
2. **Instelling + etiketten** — instelling `studio.autoDjInDecks` (worker, hot reload);
   motor houdt per lopend/volgend nummer een deckletter bij en levert `studio.auto` in de state.
3. **Meters per deck** — `Deck` krijgt een eigen meter en een `level` (fades × ramp), zodat
   positie, uitslag en het volumebalkje per deck in de meterframes zitten.
4. **Website** — `PlayerDeck` toont het Auto DJ-nummer, volumebalkje, vergrendeling;
   `AutomationPanel` compact; "Load into A/B" uit tijdens Auto DJ.
5. **Naadloos overnemen/teruggeven** — `StudioPlayer.adopt(deck)` / `StudioPlayer.handOff()`;
   motor `adoptCurrent`.

## Tests

- om en om wisselen A/B, ook na een handmatig stuk;
- overnemen midden in een nummer en midden in een crossfade: geen stilte;
- teruggeven met en zonder klaargezet nummer;
- nieuws op het hele uur met de instelling aan;
- geschiedenis van handmatige nummers.

## Risico's

- Overnemen/teruggeven wisselt de eigenaar van lopende audio: als laatste gebouwd, meest getest.
  Terugval: instelling uit.
- Statistieken gaan handmatige nummers meetellen (bedoeld).
