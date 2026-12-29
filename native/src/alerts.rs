use serde_json::{json, Value};
use std::collections::{BTreeMap, VecDeque};

type Key = (String, String);

/// Track transitions in the existing live metadata, not transcript content.
/// A stable waiting signal produces one alert until it clears or changes.
#[derive(Default)]
pub(crate) struct Alerts {
    active: BTreeMap<Key, String>,
    queue: VecDeque<(Key, String)>,
}

impl Alerts {
    pub(crate) fn update(&mut self, signals: &[Value]) -> Value {
        let mut current = BTreeMap::new();
        for signal in signals {
            let (Some(provider), Some(id), Some(status)) = (
                signal["provider"].as_str(),
                signal["id"].as_str(),
                signal["live"].as_str(),
            ) else {
                continue;
            };
            if !matches!(provider, "claude" | "antigravity")
                || !matches!(status, "waiting" | "failed")
                || id.is_empty()
                || id.len() > 256
            {
                continue;
            }
            current.insert((provider.to_owned(), id.to_owned()), status.to_owned());
        }
        self.queue
            .retain(|(key, status)| current.get(key) == Some(status));
        for (key, status) in &current {
            if self.active.get(key) != Some(status) {
                self.queue.push_back((key.clone(), status.clone()));
            }
        }
        self.active = current;
        let count = self.queue.len().min(12);
        Value::Array(self.queue.drain(..count).map(|((provider, id), status)| {
            json!({
                "title": if provider == "claude" { "Claude" } else { "Antigravity" },
                "message": if status == "waiting" { "会话正在等待操作" } else { "会话执行失败" },
                "data": { "provider": provider, "id": id, "live": status }
            })
        }).collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_transitions_and_omits_private_metadata() {
        let mut alerts = Alerts::default();
        let waiting =
            json!({"id":"s1","provider":"claude","live":"waiting","process":{"path":"private"}});
        let failed = json!({"id":"s1","provider":"claude","live":"failed"});
        let result = alerts.update(&[waiting.clone(), waiting.clone()]);
        assert_eq!(result.as_array().unwrap().len(), 1);
        assert!(!result.to_string().contains("private"));
        assert_eq!(alerts.update(&[waiting.clone()]), json!([]));
        assert_eq!(alerts.update(&[failed])[0]["data"]["live"], "failed");
        assert_eq!(alerts.update(&[]), json!([]));
        assert_eq!(alerts.update(&[waiting])[0]["data"]["live"], "waiting");
    }

    #[test]
    fn host_batch_limit_does_not_drop_or_resurface_alerts() {
        let mut alerts = Alerts::default();
        let values: Vec<_> = (0..14)
            .map(|i| json!({"provider":"antigravity", "id":i.to_string(), "live":"waiting"}))
            .collect();
        assert_eq!(alerts.update(&values).as_array().unwrap().len(), 12);
        assert_eq!(alerts.update(&values).as_array().unwrap().len(), 2);
        assert_eq!(alerts.update(&values), json!([]));
        alerts.update(&[]);
        alerts.update(&values);
        assert_eq!(alerts.update(&[]), json!([]));
    }
}
