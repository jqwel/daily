"use strict";

const atlasCoreUsage = {
  "Cheese fondue": ["Cheese fondue is served in a shared pot, and everyone dips bread into the melted cheese.", "奶酪火锅用一口锅端上桌，大家把面包蘸进融化的奶酪里吃。"],
  "country": ["Which country issued your passport?", "你的护照是哪个国家签发的？"],
  "state": ["Florida is the only state we visited on this trip.", "佛罗里达州是这趟旅行中我们到过的唯一一个州。"],
  "territory": ["The ferry crosses into another territory.", "渡轮驶入了另一片领地。"],
  "capital": ["We took the morning train to the capital.", "我们坐早班火车去首都。"],
  "flag": ["A flag flew above the town hall.", "市政厅上方飘着一面旗帜。"],
  "continent": ["Our journey took us across the continent by rail.", "这趟旅程中，我们坐火车横穿了整个大陆。"],
  "area": ["The shaded area marks the old town.", "阴影区域标出了老城区。"],
  "population": ["The island's population rises in summer.", "夏天岛上的人口会增加。"],
  "visits": ["The park counts visits at each entrance.", "公园在每个入口统计到访次数。"],
  "landmark": ["The old lighthouse is a useful landmark for sailors.", "老灯塔是水手辨认方位的好地标。"],
  "souvenir": ["I kept the ferry ticket as a souvenir.", "我留着渡轮票作纪念。"],
  "outline": ["I traced the outline of the island on my map.", "我在地图上描出了岛的轮廓。"],
  "border": ["The river forms a natural border.", "这条河形成了天然边界。"],
  "federal district": ["Our map shows the federal district in a different color.", "我们的地图用另一种颜色标出了联邦特区。"],
  "capital city": ["The capital city is smaller than the country's main port.", "首都比这个国家的主要港口城市小。"],
  "more populous": ["The coast is more populous than the interior.", "沿海地区的人口比内陆多。"],
  "larger": ["The bay looks larger at high tide.", "涨潮时海湾看起来更大。"],
  "island": ["The last boat to the island leaves at dusk.", "开往岛上的末班船在黄昏时离岸。"],
  "square kilometers": ["The reserve covers twenty square kilometers.", "保护区占地二十平方公里。"],
  "region": ["Rain is common in this region in early spring.", "这一地区在初春经常下雨。"],
};

function atlasExample(w, placeName, placeZh) {
    const known = atlasCoreUsage[w.en];
    if (known) return known;
    if (w.kind === "place") return ["We marked " + w.en + " on the map.", "我们在地图上标出了" + w.zh + "。"];
    if (w.kind === "capital") return ["The timetable lists " + w.en + " as our next stop.", "时刻表显示下一站是" + w.zh + "。"];
    if (w.kind === "sight") return ["One of our postcards shows " + w.en + ".", "我们的一张明信片上印着" + w.zh + "。"];
    if (w.kind === "souvenir") return ["The label on the souvenir reads “" + w.en + "”.", "纪念品的标签上写着「" + w.zh + "」。"];
    return ["The guide to " + placeName + " includes a section on “" + w.en + "”.",
      "这本" + placeZh + "指南专门用一节介绍「" + w.zh + "」。"];
  }
