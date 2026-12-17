const express = require("express");
const { all } = require("../db");
const router = express.Router();

router.get("/products", (_req, res) => {
  const products = all("SELECT * FROM products ORDER BY featured DESC, id ASC");
  const variants = all("SELECT * FROM product_variants ORDER BY price ASC");
  const result = products.map(p => ({
    id: p.id,
    name: p.name,
    producer: p.producer,
    type: p.type,
    grape: p.grape,
    country: p.country,
    region: p.region,
    abv: p.abv,
    size: p.size,
    rating: p.rating,
    reviews: p.reviews,
    temperature: p.temperature,
    pairing: p.pairing,
    story: p.story,
    profile: JSON.parse(p.profile_json),
    featured: Boolean(p.featured),
    hasGiftBox: Boolean(p.has_gift_box),
    image: p.image,
    variants: variants
      .filter(v => v.product_id === p.id)
      .map(v => ({
        vid: v.vid,
        label: v.label,
        vintage: v.vintage,
        price: v.price,
        oldPrice: v.old_price,
        stock: v.stock,
        score: v.score,
        isGift: Boolean(v.is_gift)
      }))
  }));
  res.json({ products: result });
});

module.exports = router;
