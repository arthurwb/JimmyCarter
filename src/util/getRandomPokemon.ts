import pokemon from "../../pokemon/pokemon.json";
import { db } from "../database";

export async function getRandomPokemon(): Promise<string> {
    const keys = Object.keys(pokemon);
    const randomKey = keys[Math.floor(Math.random() * keys.length)];

    const randomPokemon = pokemon[
        randomKey as keyof typeof pokemon
    ];

    const pokemonName = randomPokemon.slug.eng;

    await db.execute(
        "INSERT INTO pokemon_history (pokemon_slug) VALUES (?)",
        [pokemonName]
    );

    console.log(pokemonName);

    return pokemonName;
}