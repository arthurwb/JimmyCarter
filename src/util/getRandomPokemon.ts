import { db } from "../database";

export interface RandomPokemon {
    name: string;
    id: number;
    capture_rate: number;
}

export async function getRandomPokemon(saveAsCatchable = false): Promise<RandomPokemon> {
    const randomKey = Math.floor(Math.random() * 999) + 1;
    const response = await fetch(`https://pokeapi.co/api/v2/pokemon-species/${randomKey}`);

    if (!response.ok) {
        throw new Error(`PokeAPI error: ${response.status}`);
    }

    const pokemon: RandomPokemon = await response.json();
    pokemon.name = pokemon.name.toLowerCase();

    await db.execute(
        "INSERT INTO pokemon_history (pokemon_slug) VALUES (?)",
        [pokemon.name]
    );

    if (saveAsCatchable) {
        await db.execute(
            `INSERT INTO catchable_pokemon
                (pokemon_id, pokemon_slug, pokemon_catchrate, creation_date)
             VALUES (?, ?, ?, ?)`,
            [
                String(pokemon.id),
                pokemon.name,
                String(pokemon.capture_rate),
                new Date().toISOString(),
            ]
        );
    }

    console.log(pokemon.name);

    return pokemon;
}
