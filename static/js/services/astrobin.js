/**
 * AstroBin's search, and its pages for equipment. The kind is 'filter', 'telescope' or 'camera'. Lenses are telescopes there.
 */

const AstroBin = {
    page: (kind, id) => `https://app.astrobin.com/equipment/explorer/${kind}/${id}`,

    // Pictures by others of a target
    search: (name) => `https://www.astrobin.com/search/?q=${encodeURIComponent(name).replace(/%20/g, '+')}`,

    // The number in what someone typed, which can also be the address of the page
    number(kind, typed) {
        const text = String(typed ?? '').trim();
        return (/^(\d{1,9})$/.exec(text) || new RegExp(`astrobin\\.com/\\S*?/${kind}/(\\d{1,9})(?!\\d)`).exec(text))?.[1];
    },
};
