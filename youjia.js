
/*
 * 实时油价查询 + 价格变化通知
 *
 * 兼容：Surge 6 / Loon
 * 数据源：http://m.qiyoujiage.com/
 *
 * 原作者：RS0485
 * 修改：@keywos
 * 整理优化：ChatGPT
 *
 * 功能：
 * 1. 查询 92 / 95 / 98 汽油及 0 号柴油
 * 2. 油价变化时发送通知
 * 3. 首次运行静默保存
 * 4. 不同地区独立保存价格
 * 5. 支持模块参数切换地区
 * 6. 支持持久化地区设置
 *
 * 地区优先级：
 * $argument > 持久化 yj > 默认地区
 *
 * 价格历史记录：
 * yj_price_地区路径
 */

// ==================== 基础配置 ====================

var DEFAULT_REGION = "shanxi-3/xian";
var STORE_KEY = "yj";
var VERSION = "2.0";

var region = DEFAULT_REGION;
var finished = false;

// ==================== 完成处理 ====================

function finish(result) {
    if (finished) return;
    finished = true;
    $done(result || {});
}

// ==================== 地区处理 ====================

function normalizeRegion(value) {
    value = String(value || "")
        .trim()
        .replace(/^\/+|\/+$/g, "")
        .replace(/\.shtml$/i, "");

    if (!/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(value)) {
        return DEFAULT_REGION;
    }

    return value;
}

function getRegion() {
    var arg = "";

    try {
        if (typeof $argument !== "undefined" && $argument) {
            arg = String($argument).trim();
        }
    } catch (e) {}

    if (arg) {
        return normalizeRegion(arg);
    }

    try {
        var saved = $persistentStore.read(STORE_KEY);

        if (saved && String(saved).trim()) {
            return normalizeRegion(saved);
        }
    } catch (e) {
        console.log("读取地区失败：" + e);
    }

    return DEFAULT_REGION;
}

// ==================== HTML 处理 ====================

function decodeHTML(str) {
    return String(str || "")
        .replace(/&nbsp;|&#160;|&#xA0;/gi, " ")
        .replace(/&amp;/gi, "&")
        .replace(/&lt;/gi, "<")
        .replace(/&gt;/gi, ">")
        .replace(/&quot;/gi, '"')
        .replace(/&#39;|&apos;/gi, "'");
}

function stripHTML(str) {
    return decodeHTML(
        String(str || "")
            .replace(/<script[\s\S]*?<\/script>/gi, "")
            .replace(/<style[\s\S]*?<\/style>/gi, "")
            .replace(/<[^>]+>/g, " ")
    ).replace(/\s+/g, " ").trim();
}

// ==================== 油价解析 ====================

function parsePrices(html) {
    var prices = [];
    var dlReg = /<dl\b[^>]*>([\s\S]*?)<\/dl>/gi;
    var block;

    while ((block = dlReg.exec(html)) !== null) {
        var content = block[1];

        var dt = content.match(/<dt\b[^>]*>([\s\S]*?)<\/dt>/i);
        var dd = content.match(/<dd\b[^>]*>([\s\S]*?)<\/dd>/i);

        if (!dt || !dd) continue;

        var name = stripHTML(dt[1]);
        var value = stripHTML(dd[1]);

        if (!/油/.test(name)) continue;

        var number = value.match(/(\d+(?:\.\d+)?)/);

        if (number) {
            prices.push({
                name: name,
                value: number[1]
            });
        }
    }

    // 备用解析
    if (prices.length === 0) {
        var reg = /<dt[^>]*>([\s\S]*?油[\s\S]*?)<\/dt>[\s\S]*?<dd[^>]*>([\s\S]*?)<\/dd>/gi;
        var match;

        while ((match = reg.exec(html)) !== null) {
            var name2 = stripHTML(match[1]);
            var value2 = stripHTML(match[2]);
            var number2 = value2.match(/(\d+(?:\.\d+)?)/);

            if (name2 && number2) {
                prices.push({
                    name: name2,
                    value: number2[1]
                });
            }
        }
    }

    // 价格名称去重
    var result = [];
    var seen = {};

    prices.forEach(function(item) {
        if (!seen[item.name]) {
            seen[item.name] = true;
            result.push(item);
        }
    });

    return result;
}

// ==================== 调价信息解析 ====================

function parseAdjustment(html) {
    var result = {
        date: "暂无",
        trend: "—",
        value: "暂无调价信息"
    };

    var match = html.match(
        /<div\s+class=["']tishi["'][^>]*>\s*<span[^>]*>([\s\S]*?)<\/span>\s*<br\s*\/?>\s*([\s\S]*?)<br\s*\/?>/i
    );

    if (!match) return result;

    var dateText = stripHTML(match[1]);
    var valueText = stripHTML(match[2]);

    var dateMatch = dateText.match(/(\d{1,2}月\d{1,2}日)/);

    if (dateMatch) {
        result.date = dateMatch[1];
    } else if (dateText) {
        result.date = dateText;
    }

    if (/下调|下跌|下降/.test(valueText)) {
        result.trend = "↓";
    } else if (/上调|上涨|上升/.test(valueText)) {
        result.trend = "↑";
    }

    var range = valueText.match(
        /(\d+(?:\.\d+)?)\s*元\/升\s*[-—至到]\s*(\d+(?:\.\d+)?)\s*元\/升/
    );

    if (range) {
        result.value = range[1] + "-" + range[2] + " 元/L";
    } else {
        var ton = valueText.match(/[\d.]+\s*元\/吨/);

        if (ton) {
            result.value = ton[0];
        } else if (valueText) {
            result.value = valueText;
        }
    }

    return result;
}

// ==================== 时间格式 ====================

function getUpdateTime() {
    var date = new Date();

    function pad(n) {
        return n < 10 ? "0" + n : String(n);
    }

    return (
        date.getFullYear() + "-" +
        pad(date.getMonth() + 1) + "-" +
        pad(date.getDate()) + " " +
        pad(date.getHours()) + ":" +
        pad(date.getMinutes())
    );
}

// ==================== 价格历史记录 ====================

function getPriceStoreKey() {
    return "yj_price_" + region.replace(/\//g, "_");
}

function readPriceHistory() {
    try {
        var data = $persistentStore.read(getPriceStoreKey());

        if (!data) return null;

        var parsed = JSON.parse(data);

        if (!parsed || !parsed.prices) return null;

        return parsed;
    } catch (e) {
        console.log("读取历史价格失败：" + e);
        return null;
    }
}

function savePriceHistory(prices) {
    var history = {
        region: region,
        prices: prices,
        updateTime: getUpdateTime()
    };

    try {
        var result = $persistentStore.write(
            JSON.stringify(history),
            getPriceStoreKey()
        );

        if (!result) {
            console.log("价格历史记录保存失败");
        }

        return !!result;
    } catch (e) {
        console.log("保存历史价格异常：" + e);
        return false;
    }
}

// ==================== 价格比较 ====================

function comparePrices(oldHistory, newPrices) {
    var changes = [];

    if (!oldHistory || !oldHistory.prices) {
        return {
            first: true,
            changes: []
        };
    }

    var oldPrices = oldHistory.prices;

    newPrices.forEach(function(item) {
        var oldItem = null;

        for (var i = 0; i < oldPrices.length; i++) {
            if (oldPrices[i].name === item.name) {
                oldItem = oldPrices[i];
                break;
            }
        }

        if (!oldItem) {
            changes.push({
                name: item.name,
                oldValue: "新增",
                newValue: item.value,
                direction: "new"
            });

            return;
        }

        var oldValue = Number(oldItem.value);
        var newValue = Number(item.value);

        if (!isFinite(oldValue) || !isFinite(newValue)) {
            return;
        }

        if (oldValue !== newValue) {
            changes.push({
                name: item.name,
                oldValue: oldItem.value,
                newValue: item.value,
                direction: newValue > oldValue ? "up" : "down"
            });
        }
    });

    return {
        first: false,
        changes: changes
    };
}

// ==================== 通知 ====================

function sendPriceNotification(changes) {
    if (!changes || changes.length === 0) return;

    var lines = [];

    changes.forEach(function(item) {
        var symbol = "•";

        if (item.direction === "up") {
            symbol = "↑";
        } else if (item.direction === "down") {
            symbol = "↓";
        } else if (item.direction === "new") {
            symbol = "+";
        }

        lines.push(
            symbol + " " + item.name + "\n" +
            item.oldValue + " → " + item.newValue + " 元/L"
        );
    });

    var content =
        "地区：" + region + "\n\n" +
        lines.join("\n\n") + "\n\n" +
        "更新时间：" + getUpdateTime();

    try {
        if (typeof $notification !== "undefined" &&
            $notification &&
            typeof $notification.post === "function") {

            $notification.post(
                "⛽ 油价发生变化",
                "发现 " + changes.length + " 项油价变动",
                content
            );
        } else {
            console.log("当前环境不支持通知 API");
        }
    } catch (e) {
        console.log("发送通知失败：" + e);
    }
}

// ==================== 面板显示 ====================

function showError(message) {
    console.log("[油价查询] " + message);

    finish({
        title: "实时油价查询失败",
        content:
            "地区：" + region + "\n" +
            "错误：" + message + "\n" +
            "请稍后重试",
        icon: "exclamationmark.triangle"
    });
}

function showPrices(prices, adjustment, comparison) {
    var lines = [];

    prices.forEach(function(item) {
        lines.push(
            item.name + "  " + item.value + " 元/L"
        );
    });

    lines.push("--------------------");

    lines.push(
        "调价信息：" +
        adjustment.date + " " +
        adjustment.trend + " " +
        adjustment.value
    );

    lines.push("--------------------");
    lines.push("地区：" + region);
    lines.push("更新时间：" + getUpdateTime());

    if (comparison.first) {
        lines.push("价格记录：已建立初始基准");
    } else if (comparison.changes.length > 0) {
        lines.push(
            "价格状态：发生 " +
            comparison.changes.length +
            " 项变化"
        );
    } else {
        lines.push("价格状态：暂无变化");
    }

    finish({
        title: "实时油价信息",
        content: lines.join("\n"),
        icon: "fuelpump.fill"
    });
}

// ==================== 主程序 ====================

try {
    region = getRegion();

    var queryURL =
        "http://m.qiyoujiage.com/" +
        region +
        ".shtml";

    console.log("[油价查询] 请求：" + queryURL);

    $httpClient.get({
        url: queryURL,
        headers: {
            "Referer": "http://m.qiyoujiage.com/",
            "User-Agent":
                "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) " +
                "AppleWebKit/605.1.15 (KHTML, like Gecko) " +
                "Version/17.0 Mobile/15E148 Safari/604.1",
            "Accept":
                "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
        }
    }, function(error, response, data) {

        if (finished) return;

        try {
            if (error) {
                showError("网络请求失败：" + error);
                return;
            }

            if (!response || response.status < 200 ||
                response.status >= 300) {
                showError("HTTP 状态异常：" +
                    (response ? response.status : "无响应"));
                return;
            }

            if (!data || typeof data !== "string") {
                showError("网页内容为空");
                return;
            }

            var prices = parsePrices(data);

            // 必须获取四种油品才允许比较和保存
            if (prices.length !== 4) {
                showError(
                    "油价解析异常，获取 " +
                    prices.length +
                    " 项，预期 4 项。未更新历史价格。"
                );
                return;
            }

            // 验证价格均为有效数字
            var valid = prices.every(function(item) {
                var n = Number(item.value);
                return isFinite(n) && n > 0;
            });

            if (!valid) {
                showError("存在无效价格，未更新历史价格");
                return;
            }

            // 读取历史数据
            var oldHistory = readPriceHistory();

            // 比较价格
            var comparison = comparePrices(
                oldHistory,
                prices
            );

            // 保存新价格
            var saved = savePriceHistory(prices);

            if (!saved) {
                console.log("警告：历史价格未能保存");
            }

            // 首次运行静默，不通知
            if (!comparison.first &&
                comparison.changes.length > 0) {

                sendPriceNotification(
                    comparison.changes
                );
            }

            // 获取调价信息
            var adjustment = parseAdjustment(data);

            // 更新面板
            showPrices(
                prices,
                adjustment,
                comparison
            );

        } catch (e) {
            showError("数据处理异常：" + e);
        }
    });

} catch (e) {
    showError("脚本执行异常：" + e);
}
