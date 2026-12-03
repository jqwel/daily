"use strict";

const gtaQuizLinks = {
    snapshot(params, round) {
        const copy = new URLSearchParams(params);
        copy.delete("option");
        copy.delete("answer");
        if (round) {
            for (const option of round.choices) copy.append("option", option);
            if (round.answer !== null) copy.set("answer", round.answer);
        }
        return copy;
    },
    round(params, id) {
        if (!params.has("option")) return undefined;
        return {id, choices: params.getAll("option"), answer: params.get("answer")};
    }
};
