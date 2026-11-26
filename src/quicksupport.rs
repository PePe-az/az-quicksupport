use hbb_common::{
    anyhow::{bail, Context},
    config::CONNECT_TIMEOUT,
    protobuf::Message as _,
    rendezvous_proto::*,
    timeout, websocket::WsFramedStream, ResultType, Stream,
};
use std::env;
use url::Url;

pub struct Session {
    pub id: String,
    pub signaling: Url,
    pub relay: Url,
    grant: String,
}

fn endpoint(variable: &str, path: &str) -> ResultType<Url> {
    let url = Url::parse(&env::var(variable).context("Missing QuickSupport endpoint")?)?;
    if url.scheme() != "wss"
        || url.host().is_none()
        || url.port_or_known_default() != Some(443)
        || url.path() != path
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        bail!("Expected the QuickSupport WSS endpoint on port 443");
    }
    Ok(url)
}

async fn connect(endpoint: &Url) -> ResultType<Stream> {
    Ok(Stream::WebSocket(
        WsFramedStream::new_verified_tls(endpoint.as_str(), CONNECT_TIMEOUT).await?,
    ))
}

impl Session {
    pub fn for_role(role: &str) -> ResultType<Self> {
        if env::var("AZ_QUICKSUPPORT_ROLE").as_deref() != Ok(role) {
            bail!("QuickSupport role does not permit this operation");
        }
        let id = env::var("AZ_QUICKSUPPORT_PEER_ID").context("Missing consent-bound receiver ID")?;
        let grant = env::var("AZ_QUICKSUPPORT_GRANT").context("Missing session authorization")?;
        if id.len() != 9 || !id.bytes().all(|byte| byte.is_ascii_digit()) || id.starts_with('0') {
            bail!("Invalid receiver ID");
        }
        if grant.len() != 43
            || !grant.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
        {
            bail!("Invalid session authorization");
        }
        let signaling = endpoint("AZ_QUICKSUPPORT_ID_WSS", "/ws/id")?;
        let relay = endpoint("AZ_QUICKSUPPORT_RELAY_WSS", "/ws/relay")?;
        if signaling.origin() != relay.origin() {
            bail!("QuickSupport endpoints must use the same server");
        }
        Ok(Self { id, signaling, relay, grant })
    }

    pub async fn register(&self, public_key: Vec<u8>) -> ResultType<Stream> {
        let mut stream = connect(&self.signaling).await?;
        let mut message = RendezvousMessage::new();
        message.set_register_pk(RegisterPk {
            id: self.id.clone(),
            uuid: self.grant.as_bytes().to_vec().into(),
            pk: public_key.into(),
            ..Default::default()
        });
        stream.send(&message).await?;
        let message = receive(&mut stream, CONNECT_TIMEOUT).await?;
        if !matches!(message.union, Some(rendezvous_message::Union::RegisterPkResponse(response))
            if response.result == register_pk_response::Result::OK.into())
        {
            bail!("QuickSupport recipient registration was rejected");
        }
        Ok(stream)
    }

    pub async fn request(&self, pair: &str) -> ResultType<Vec<u8>> {
        let mut stream = connect(&self.signaling).await?;
        let mut message = RendezvousMessage::new();
        message.set_request_relay(RequestRelay {
            id: self.id.clone(),
            uuid: pair.to_owned(),
            token: self.grant.clone(),
            ..Default::default()
        });
        stream.send(&message).await?;
        let result = receive(&mut stream, CONNECT_TIMEOUT).await?;
        let Some(rendezvous_message::Union::RelayResponse(response)) = result.union else {
            bail!("Expected authorized QuickSupport relay response");
        };
        if response.uuid != pair || response.relay_server != self.relay.as_str() || response.pk().is_empty() {
            bail!("QuickSupport did not confirm the expected receiver and relay");
        }
        Ok(response.pk().to_vec())
    }

    pub async fn connect_relay(&self, pair: &str, role: &str) -> ResultType<Stream> {
        let mut stream = connect(&self.relay).await?;
        let mut message = RendezvousMessage::new();
        message.set_request_relay(RequestRelay {
            uuid: pair.to_owned(),
            token: format!("{role}:{}", self.grant),
            ..Default::default()
        });
        stream.send(&message).await?;
        Ok(stream)
    }
}

pub async fn receive(stream: &mut Stream, milliseconds: u64) -> ResultType<RendezvousMessage> {
    let bytes = timeout(milliseconds, stream.next())
        .await?
        .context("QuickSupport connection was closed")??;
    Ok(RendezvousMessage::parse_from_bytes(&bytes)?)
}
