import base64
import io
from PIL import Image
from test_event_permissions import register, auth, event_payload


def photo():
    output=io.BytesIO();Image.new('RGB',(20,20),'blue').save(output,'JPEG')
    return 'data:image/jpeg;base64,'+base64.b64encode(output.getvalue()).decode()


def test_event_photo_shared_only_with_members_and_removal(client):
    leader=register(client,'leader-user','Líder');member=register(client,'member-user','Integrante');outsider=register(client,'outsider-user','Visitante')
    created=client.post('/api/collaboration/events',headers=auth(leader),json=event_payload())
    assert created.status_code==201,created.json
    event_id=created.json['id'];url='/api/collaboration/events/'+event_id
    image=photo();payload={'photoUrl':image,'remoteVersion':created.json['remoteVersion']}
    assert client.put(url+'/photo',json=payload).status_code==401
    assert client.put(url+'/photo',headers=auth(outsider),json=payload).status_code==403
    updated=client.put(url+'/photo',headers=auth(member),json=payload)
    assert updated.status_code==200,updated.json
    assert updated.json['photoShared'] is True and updated.json['photoUrl']==image
    assert updated.json['remoteVersion']>created.json['remoteVersion']
    assert client.get(url,headers=auth(leader)).json['photoUrl']==image
    assert client.get(url,headers=auth(outsider)).status_code==403
    assert client.get('/api/collaboration/events',headers=auth(member)).json['events'][0]['photoUrl']==image
    assert client.put(url+'/photo',headers=auth(leader),json=payload).status_code==409
    removed=client.put(url+'/photo',headers=auth(leader),json={'photoUrl':None,'remoteVersion':updated.json['remoteVersion']})
    assert removed.status_code==200
    state=client.get(url,headers=auth(member)).json
    assert state['photoShared'] is True and state['photoUrl'] is None
    assert state['repertoire']==removed.json['repertoire']


def test_event_photo_validates_content(client):
    token=register(client,'leader-user','Líder');register(client,'member-user','Integrante')
    created=client.post('/api/collaboration/events',headers=auth(token),json=event_payload())
    url='/api/collaboration/events/'+created.json['id']+'/photo'
    for value in ['https://example.com/image.jpg','data:image/svg+xml;base64,PHN2Zz4=', 'data:image/jpeg;base64,bm90LWFuLWltYWdl',123,'x'*1500001]:
        response=client.put(url,headers=auth(token),json={'photoUrl':value})
        assert response.status_code in (400,413),response.json
